import React, { useState, useEffect, useRef, useCallback } from 'react';
import { flushSync } from 'react-dom';

import { useSearchParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Text, Video, Camera, Mic, MicOff, Zap, Upload, Image, FileVideo, Clock, X, Plus, Film, ImageIcon, Trash2, Calendar, Eye, Lock, Unlock, BarChart3, Users, TrendingUp, Play, Square, Brain, Loader2, Crop, AlertTriangle, ShieldCheck, SwitchCamera, ScreenShare, MonitorUp, MessageCircle, Minimize2, Maximize2, Wifi, WifiOff } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import MediaCropper from '@/components/MediaCropper';
import ExternalAudioPicker from '@/components/ExternalAudioPicker';
import {
  attachExternalAudioToRecording,
  clearSavedExternalAudio,
  loadSavedExternalAudio,
  readExternalAudioFromSearch,
  saveExternalAudio,
  type ExternalAudioTrack,
} from '@/lib/external-audio';
import { classifyAudio, isReusableAudio } from '@/lib/audio-guard';
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { showSuccess as _showSuccess, showError } from '@/utils/toast';
import { validateVideoDuration } from '@/lib/thoughts';
import { compressImage } from '@/lib/utils';
import { markHasRealContent } from '@/lib/data';
import { broadcastPostCreated, captureVideoPoster } from '@/lib/feed-store';
import { deleteContent } from '@/utils/delete';
import { markDeletedLocally } from '@/utils/deleted-ids';
import { computeContentFingerprint, checkContentDuplicate, contentHashOf, rememberFileFingerprint, isDuplicateError } from '@/lib/content-fingerprint';

import { screenMedia, type ScreenResult } from '@/lib/moderation';
import {
  isNativeScreenRecorderAvailable,
  startNativeScreenRecording,
  stopNativeScreenRecording,
  nativeRecordingToBlob,
} from '@/lib/native-screen-recorder';
import { LiveRelay } from '@/lib/live-relay';
import LiveChatOverlay from '@/components/LiveChatOverlay';
import LiveChatPanel from '@/components/LiveChatPanel';
import { inferMimeType, isImageFile, isVideoFile, isAudioFile, isMediaFile } from '@/lib/mime';
import { setAppBusy, useBackOverlay } from '@/lib/back-navigation';
import { IS_AMAZON_BUILD } from '@/lib/store-channel';
import { setUploadState, getUploadState, subscribeUpload } from '@/lib/upload-store';import api, { type UploadProgress, type UploadResult } from '@/lib/api';
import { checkAuthStatus } from '@/lib/auth';
import { loadScheduled, saveScheduled, loadDrafts, saveDrafts } from '@/lib/scheduled-store';import { currentAuthor, pickDisplayName } from '@/lib/identity';
import { useEntitlements } from '@/hooks/use-entitlements';
import { toCount } from '@/lib/count';

// Freshest real author identity: profile edits (name/avatar) win over the auth
// record. Never returns a placeholder — the server stamps the authenticated
// account when the local cache is incomplete.
function getCurrentAuthor(): { userId: string; username: string; avatar: string } {
  const identity = currentAuthor();
  let username = pickDisplayName(identity.username, identity.name);
  // Recover from a missing `equyvo_cognito_user` cache: fall back to the
  // stored profile or email local-part instead of "anonymous".
  if (!username && !identity.id) {
    try {
      const legacy = localStorage.getItem('equyvo_cognito_user');
      if (legacy) {
        const u = JSON.parse(legacy);
        username = pickDisplayName(u?.username, u?.fullName, u?.name) || '';
      }
    } catch { /* ignore */ }
  }
  if (!username) {
    try {
      const profile = JSON.parse(localStorage.getItem('userProfile') || 'null');
      username = pickDisplayName(profile?.username, profile?.name) || '';
    } catch { /* ignore */ }
  }
  return { userId: identity.id, username, avatar: identity.avatar };
}

// Last-resort recovery when the local identity cache is empty but a session
// token still exists (e.g. app upgraded from a build that did not store the
// user object). Never blocks publishing for long.
async function resolveCurrentAuthor(): Promise<{ userId: string; username: string; avatar: string }> {
  const local = getCurrentAuthor();
  if (local.userId || local.username) return local;
  try {
    const status = await checkAuthStatus();
    if (status.user) {
      const identity = currentAuthor();
      return {
        userId: identity.id || local.userId,
        username: pickDisplayName(identity.username, identity.name),
        avatar: identity.avatar,
      };
    }
  } catch { /* publish anyway — the server knows the session */ }
  return local;
}

// Local pre-upload preview: shows BOTH the file name and a live
// thumbnail/preview (image <img>, video <video>) before anything is posted.
function useLocalPreviewUrl(file: File | null | undefined): string {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!file) {
      setUrl('');
      return;
    }
    let u = '';
    try {
      u = URL.createObjectURL(file);
      setUrl(u);
    } catch {
      setUrl('');
      return;
    }
    return () => {
      try {
        URL.revokeObjectURL(u);
      } catch { /* ignore */ }
    };
  }, [file]);
  return url;
}

const LocalMediaThumb: React.FC<{ file: File; className?: string }> = ({ file, className }) => {
  const url = useLocalPreviewUrl(file);
  const cls = className || 'h-14 w-14 rounded-lg object-cover border bg-black';
  if (!url) {
    return (
      <div className="flex h-14 w-14 items-center justify-center rounded-lg border bg-muted">
        {isImageFile(file) ? (
          <ImageIcon className="h-5 w-5 text-blue-500" />
        ) : (
          <FileVideo className="h-5 w-5 text-green-500" />
        )}
      </div>
    );
  }
  if (isImageFile(file)) {
    return <img src={url} alt={file.name} className={cls} />;
  }
  if (isVideoFile(file)) {
    return <video src={`${url}#t=0.1`} className={cls} muted playsInline preload="metadata" />;
  }
  return (
    <div className="flex h-14 w-14 items-center justify-center rounded-lg border bg-muted">
      <FileVideo className="h-5 w-5 text-muted-foreground" />
    </div>
  );
};

type ThumbKind =
  | 'video'
  | 'story'
  | 'photo'
  | 'moment'
  | 'thought'
  | 'live'
  | 'pending-video'
  | 'pending-moment'
  | 'pending-thought'
  | 'pending-story';

interface ThumbCropState {
  src: string;
  aspect: number;
  outW: number;
  outH: number;
  title: string;
  target: { kind: ThumbKind; id: string };
}

const THUMB_SPEC: Record<ThumbKind, { aspect: number; outW: number; outH: number; label: string }> = {
  video: { aspect: 16 / 9, outW: 1280, outH: 720, label: 'video thumbnail' },
  photo: { aspect: 16 / 9, outW: 1280, outH: 720, label: 'photo thumbnail' },
  live: { aspect: 16 / 9, outW: 1280, outH: 720, label: 'stream thumbnail' },
  story: { aspect: 9 / 16, outW: 720, outH: 1280, label: 'story cover' },
  moment: { aspect: 9 / 16, outW: 720, outH: 1280, label: 'moment cover' },
  thought: { aspect: 16 / 9, outW: 1280, outH: 720, label: 'thought thumbnail' },
  'pending-video': { aspect: 16 / 9, outW: 1280, outH: 720, label: 'video thumbnail' },
  'pending-moment': { aspect: 9 / 16, outW: 720, outH: 1280, label: 'moment cover' },
  'pending-thought': { aspect: 16 / 9, outW: 1280, outH: 720, label: 'thought thumbnail' },
  'pending-story': { aspect: 9 / 16, outW: 720, outH: 1280, label: 'story cover' },
};

/** Recording-seconds → m:ss for the camera REC badge. */
function fileVideoFormatSecs(total: number): string {
  const s = Math.max(0, Math.floor(total || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ── Recording + big-file helpers (module level) ─────────────────────────────
// Android WebView and older browsers reject a hard-coded
// 'video/webm;codecs=vp9' (the historical live-recording crash). Probe
// supported containers in preference order — mp4 first, because Android
// WebView plays it natively and R2 range playback serves it everywhere.
function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const prefs = [
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  try {
    const supported = prefs.filter((m) => {
      try { return !!MediaRecorder.isTypeSupported(m); } catch { return false; }
    });
    return supported[0] || '';
  } catch { return ''; }
}

/** File extension for a recorded container mime ('' probe → mp4 default). */
function extForMime(mime: string): string {
  const m = (mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('aac')) return 'mp4';
  if (m.includes('matroska')) return 'mkv';
  if (m.includes('webm') || m.includes('vorbis') || m.includes('opus')) return 'webm';
  return 'mp4';
}

/**
 * Start a recorder, trying several containers. Android WebViews regularly
 * report a MIME as supported via isTypeSupported() but then throw from
 * start() ("there was an error starting the media recorder") because no
 * encoder is available for that exact codec combination. Trying a sequence
 * (and the bare constructor last) keeps live recording working across devices.
 */
function startRecorder(ms: MediaStream, timeslice = 1000): MediaRecorder {
  if (!ms || !ms.getVideoTracks().some((t) => t.readyState === 'live')) {
    throw new Error('No live video track is available to record.');
  }
  const candidates: (string | undefined)[] = [
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    undefined,
  ];
  let lastErr: unknown = null;
  for (const mime of candidates) {
    let rec: MediaRecorder | null = null;
    try {
      if (mime) {
        try {
          if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported(mime)) continue;
        } catch { continue; }
        rec = new MediaRecorder(ms, { mimeType: mime });
      } else {
        if (typeof MediaRecorder === 'undefined') continue;
        rec = new MediaRecorder(ms);
      }
      rec.start(timeslice);
      return rec;
    } catch (e) {
      lastErr = e;
      try { if (rec && rec.state !== 'inactive') rec.stop(); } catch { /* ignore */ }
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error('This device could not start video recording. Update Android System WebView and try again.');
}

/** Real duration (seconds) of a video Blob via metadata — promise never rejects. */
function probeVideoDuration(src: Blob): Promise<number | undefined> {
  return new Promise((resolve) => {
    try {
      if (!isVideoFile(src)) { resolve(undefined); return; }
      const url = URL.createObjectURL(src);
      const el = document.createElement('video');
      let settled = false;
      const done = (v: number | undefined) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
        try { el.removeAttribute('src'); } catch { /* ignore */ }
        resolve(v);
      };
      const timer = setTimeout(() => done(undefined), 8000);
      el.preload = 'metadata';
      el.muted = true;
      (el as any).playsInline = true;
      el.onloadedmetadata = () => {
        const d = Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration) : undefined;
        done(d);
      };
      el.onerror = () => done(undefined);
      el.src = url;
    } catch { resolve(undefined); }
  });
}

const CreatePage = () => {
  const deferredSuccess = (message: string) => {
    // Make the upload widgets HONEST: clear the upload progress UI at the very
    // moment the "content uploaded" notification appears, so the progress bar
    // and loading widget can never linger in an uploading state after the
    // upload has actually finished. Reset both local and global state so
    // every surface (Create page overlay, global top bar) hides together.
    flushSync(() => {
      setIsUploading(false);
      setUploadProgress(null);
      try { setUploadState({ isUploading: false, progress: null }); } catch { /* ignore */ }
    });
    _showSuccess(message);
  };
  // Deep-link a composer section: /app/create?tab=moment opens the Moments
  // composer directly (Moments' empty state sends users there) so tapping
  // "Create a moment" never lands on the wrong composer type.
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<string>(() => {
    const t = searchParams.get('tab');
    const valid = ['story', 'text-story', 'thought', 'photo', 'video', 'live', 'moment', 'camera'];
    return t && valid.includes(t) ? t : 'story';
  });
  const [storyFiles, setStoryFiles] = useState<File[]>([]);
  const [thoughtContent, setThoughtContent] = useState('');
  const [thoughtVideo, setThoughtVideo] = useState<File | null>(null);
  const [liveTitle, setLiveTitle] = useState('');
  const [liveDescription, setLiveDescription] = useState('');
  const [liveThumbnailFile, setLiveThumbnailFile] = useState<File | null>(null);
  const [liveThumbnailPreview, setLiveThumbnailPreview] = useState<string>('');
  const [isRecording, setIsRecording] = useState(false);
  const [mediaRecorder, setMediaRecorder] = useState<MediaRecorder | null>(null);
  const [recordedChunks, setRecordedChunks] = useState<Blob[]>([]);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [textStoryContent, setTextStoryContent] = useState('');
  const [textStoryBackground, setTextStoryBackground] = useState('#000000');
  const [textStoryColor, setTextStoryColor] = useState('#FFFFFF');
  const [textStoryChatWithAudience, setTextStoryChatWithAudience] = useState(false);
  const [textStoryChatPrompt, setTextStoryChatPrompt] = useState('Chat with your creator');
  const [textStoryBoxColor, setTextStoryBoxColor] = useState<'auto' | 'white' | 'black'>('auto');
  const [textStoryThumbFile, setTextStoryThumbFile] = useState<File | null>(null);
  const [textStoryThumbPreview, setTextStoryThumbPreview] = useState<string>('');
  // Poll inside text story: a poll is a text-story variant with a question + options.
  const [textStoryPollMode, setTextStoryPollMode] = useState(false);
  const [textStoryPollQuestion, setTextStoryPollQuestion] = useState('');
  const [textStoryPollOptions, setTextStoryPollOptions] = useState<string[]>(['', '']);
  const [photoFiles, setPhotoFiles] = useState<File[]>([]);
  const [videoFiles, setVideoFiles] = useState<File[]>([]);
  const [photoCaption, setPhotoCaption] = useState('');
  const [momentFiles, setMomentFiles] = useState<File[]>([]);
  const [momentContent, setMomentContent] = useState('');
  const [videoCaption, setVideoCaption] = useState('');

  // External background audio. Shared by the "Use this audio" page, the
  // Moments/Photos composers and the camera recorder.
  const [externalAudio, setExternalAudio] = useState<ExternalAudioTrack | null>(() => {
    const initial = readExternalAudioFromSearch(window.location.search) || loadSavedExternalAudio();
    return initial && isReusableAudio(initial) ? initial : null;
  });
  const cameraAudioMixRef = useRef<{ dispose: () => void } | null>(null);

  // The create page now stays mounted while navigating between tabs, so its
  // one-time state initializer cannot react to a later ?tab= deep link
  // (e.g. "Create a moment" from the Moments empty state). Follow the param
  // while it is present; clearing the param leaves the user's chosen tab.
  const deepLinkTab = searchParams.get('tab');
  useEffect(() => {
    if (!deepLinkTab) return;
    const valid = ['story', 'text-story', 'thought', 'photo', 'video', 'live', 'moment', 'camera'];
    if (valid.includes(deepLinkTab)) setActiveTab(deepLinkTab);
  }, [deepLinkTab]);

  // "Use this audio" deep link: /app/create?tab=moment&audio=<track>
  // CreatePage stays mounted between routes, so this must follow the params.
  const deepLinkAudio = searchParams.get('audio');
  useEffect(() => {
    const track = readExternalAudioFromSearch(searchParams.toString());
    if (!track) return;
    if (!isReusableAudio(track)) {
      setExternalAudio(null);
      clearSavedExternalAudio();
      showError('That audio is someone’s original audio. Only licensed music or your own uploads can be used.');
      return;
    }
    // Re-verify with the AI rights guard — a URL can be hand-crafted.
    void classifyAudio(track, getCurrentAuthor().userId).then((verdict) => {
      if (!verdict.reusable) {
        setExternalAudio(null);
        clearSavedExternalAudio();
        showError(verdict.reason || 'This audio is not licensed for reuse.');
        return;
      }
      setExternalAudio(track);
      saveExternalAudio(track);
      _showSuccess(`Audio ready: ${track.name}. Add it to a Moment or Photo.`);
    });
  }, [deepLinkAudio]);
  // Guard: external audio is supported ONLY by Moments and Photos (and by the
  // camera when its capture is routed to one of those two sections).
  const externalAudioAllowed = (tab: string) => tab === 'photo' || tab === 'moment'
    || (tab === 'camera' && (cameraDest === 'photo' || cameraDest === 'moment'));

  // ---- Content-safety gate (visible warning + pick blocked) ----------------
  // Files are screened the moment they are picked. Anything the safety check
  // flags (adult/18+, violence, exploitation, illegal or prohibited media)
  // never enters the editor and triggers this warning dialog instead.
  const [safetyWarn, setSafetyWarn] = useState<{ name: string; category: ScreenResult['category']; message?: string }[] | null>(null);
  const [safetyChecking, setSafetyChecking] = useState(false);

  // ---- Pre-publish custom thumbnails (one section per media tab, like Live) ----
  // Each video/moment/thought/story tab gets its own separate thumbnail picker.
  // The picked file is uploaded at post time and used as the thumbnail/poster
  // for that batch, overriding the auto-captured poster.
  const [videoThumbFile, setVideoThumbFile] = useState<File | null>(null);
  const [videoThumbPreview, setVideoThumbPreview] = useState<string>('');
  const [momentThumbFile, setMomentThumbFile] = useState<File | null>(null);
  const [momentThumbPreview, setMomentThumbPreview] = useState<string>('');
  const [thoughtThumbFile, setThoughtThumbFile] = useState<File | null>(null);
  const [thoughtThumbPreview, setThoughtThumbPreview] = useState<string>('');
  const [storyThumbFile, setStoryThumbFile] = useState<File | null>(null);
  const [storyThumbPreview, setStoryThumbPreview] = useState<string>('');

  const [thumbCrop, setThumbCrop] = useState<ThumbCropState | null>(null);
  const [thumbBusyId, setThumbBusyId] = useState<string | null>(null);
  const thumbTargetRef = useRef<{ kind: ThumbKind; id: string } | null>(null);

  const clearVideoThumb = () => {
    if (videoThumbPreview.startsWith('blob:')) {
      try { URL.revokeObjectURL(videoThumbPreview); } catch { /* ignore */ }
    }
    setVideoThumbFile(null);
    setVideoThumbPreview('');
  };
  const clearMomentThumb = () => {
    if (momentThumbPreview.startsWith('blob:')) {
      try { URL.revokeObjectURL(momentThumbPreview); } catch { /* ignore */ }
    }
    setMomentThumbFile(null);
    setMomentThumbPreview('');
  };
  const clearThoughtThumb = () => {
    if (thoughtThumbPreview.startsWith('blob:')) {
      try { URL.revokeObjectURL(thoughtThumbPreview); } catch { /* ignore */ }
    }
    setThoughtThumbFile(null);
    setThoughtThumbPreview('');
  };
  const clearStoryThumb = () => {
    if (storyThumbPreview.startsWith('blob:')) {
      try { URL.revokeObjectURL(storyThumbPreview); } catch { /* ignore */ }
    }
    setStoryThumbFile(null);
    setStoryThumbPreview('');
  };

  /** Upload a pre-publish thumbnail file; returns '' on failure. */
  const uploadPendingThumb = async (file: File | null): Promise<string> => {
    if (!file) return '';
    try {
      const up = isImageFile(file) ? await compressImage(file) : file;
      const { data, error } = await api.uploadFile(up, 'equyvo/thumbnails');
      if (error || !data?.secureUrl) throw new Error(error || 'Thumbnail upload failed');
      try { if (data?.publicId) uploadedKeysForCancelRef.current.push(String(data.publicId)); } catch {}
      return data.secureUrl;
    } catch {
      showError('Custom thumbnail upload failed — using auto poster instead.');
      return '';
    }
  };

  /** A cover/thumbnail may only exist alongside its actual media. This is the
   *  single gate used by every picker, so a cover can never be uploaded (or
   *  even selected) unless that tab's media is already chosen. */
  const hasMediaForPending = (
    kind: 'pending-video' | 'pending-moment' | 'pending-thought' | 'pending-story',
  ): boolean => {
    if (kind === 'pending-video') return videoFiles.length > 0;
    if (kind === 'pending-moment') return momentFiles.length > 0;
    if (kind === 'pending-thought') return thoughtVideo !== null;
    return storyFiles.length > 0;
  };

  const pendingMediaHint = (
    kind: 'pending-video' | 'pending-moment' | 'pending-thought' | 'pending-story',
  ): string => {
    if (kind === 'pending-video') return 'Select at least one video first — a thumbnail needs its video.';
    if (kind === 'pending-moment') return 'Select at least one moment photo/video first — a cover needs its media.';
    if (kind === 'pending-thought') return 'Attach the thought photo/video first — a thumbnail needs its media.';
    return 'Select at least one story photo/video first — a cover needs its media.';
  };

  /** Open the shared cropper for a pre-publish (not yet posted) thumbnail. */
  const openPendingThumbPicker = (
    kind: 'pending-video' | 'pending-moment' | 'pending-thought' | 'pending-story',
  ) => {
    if (!hasMediaForPending(kind)) {
      showError(pendingMediaHint(kind));
      return;
    }
    thumbTargetRef.current = { kind, id: kind };
    const input = document.getElementById('custom-thumb-upload') as HTMLInputElement | null;
    if (input) {
      input.value = '';
      input.click();
    }
  };

  /** Photos are their own preview: custom covers are a video-only feature.
   *  A separate thumb file for a photo demotes the original image on write
   *  (the original used to vanish from R2 while the cover survived). */
  const thumbBlockedForPhoto = (kind: ThumbKind, id: string): boolean => {
    if (kind === 'video' || kind === 'live' || kind.startsWith('pending-')) return false;
    if (kind === 'photo') return uploadedPhotos.find(p => p.id === id)?.mediaType !== 'video';
    if (kind === 'story') return uploadedStories.find(s => s.id === id)?.type !== 'video';
    if (kind === 'thought') return uploadedThoughts.find(x => x.id === id)?.mediaType !== 'video';
    if (kind === 'moment') return uploadedMoments.find(m => m.id === id)?.mediaType !== 'video';
    return false;
  };

  const openThumbUpload = (kind: ThumbKind, id: string) => {
    // Live streams have no file: the title is the media commitment.
    if (kind === 'live' && !liveTitle.trim()) {
      showError('Enter a stream title first — a thumbnail needs its stream.');
      return;
    }
    if (thumbBlockedForPhoto(kind, id)) {
      showError('Photos are their own preview — thumbnails apply to videos only.');
      return;
    }
    thumbTargetRef.current = { kind, id };
    const input = document.getElementById('custom-thumb-upload') as HTMLInputElement | null;
    if (input) {
      input.value = '';
      input.click();
    }
  };

  const openThumbAdjust = (kind: ThumbKind, id: string, src: string) => {
    if (!src) {
      showError('No thumbnail to adjust yet — upload a separate one first.');
      return;
    }
    if (thumbBlockedForPhoto(kind, id)) {
      showError('Photos are their own preview — thumbnails apply to videos only.');
      return;
    }
    const spec = THUMB_SPEC[kind] || THUMB_SPEC.video;
    setThumbCrop({
      src,
      aspect: (spec && spec.aspect) || 16 / 9,
      outW: (spec && spec.outW) || 1280,
      outH: (spec && spec.outH) || 720,
      title: `Adjust ${(spec && spec.label) || 'thumbnail'}`,
      target: { kind, id },
    });
  };

  const handleCustomThumbPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const t = thumbTargetRef.current;
    thumbTargetRef.current = null;
    if (!file) return;
    if (!t) {
      showError('Upload target could not be identified. Please try again.');
      return;
    }
    if (!isImageFile(file)) {
      showError('Please select an image file');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showError('Thumbnail must be less than 5MB');
      return;
    }

    const rawKind = (typeof t === 'object' && t !== null) ? t.kind : (typeof t === 'string' ? t : undefined);
    const rawId = (typeof t === 'object' && t !== null) ? t.id : (typeof t === 'string' ? t : undefined);
    const kind: ThumbKind = (rawKind && rawKind in THUMB_SPEC) ? (rawKind as ThumbKind) : 'video';
    const id: string = rawId || kind;
    // Defense in depth: even if the picker was forced open, a pre-publish
    // cover is rejected here unless its media is currently selected.
    if (
      (kind === 'pending-video' || kind === 'pending-moment' || kind === 'pending-thought' || kind === 'pending-story') &&
      !hasMediaForPending(kind)
    ) {
      showError(pendingMediaHint(kind));
      return;
    }
    const spec = THUMB_SPEC[kind] || THUMB_SPEC.video;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const src = typeof reader.result === 'string' ? reader.result : '';
        if (!src) throw new Error('Could not read image');
        setThumbCrop({
          src,
          aspect: (spec && spec.aspect) || 16 / 9,
          outW: (spec && spec.outW) || 1280,
          outH: (spec && spec.outH) || 720,
          title: `Crop ${(spec && spec.label) || 'thumbnail'}`,
          target: { kind, id },
        });
      } catch {
        showError('Could not process thumbnail image. Please try another one.');
      }
    };
    reader.onerror = () => {
      showError('Failed to read image file. Please try another one.');
    };
    reader.readAsDataURL(file);
  };

  // New states for scheduling and content management
  const [scheduledPosts, setScheduledPosts] = useState<ScheduledPost[]>([]);
  const [draftPosts, setDraftPosts] = useState<DraftPost[]>([]);
  const [storeReady, setStoreReady] = useState(false);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [scheduleDateTime, setScheduleDateTime] = useState('');
  const [currentContentType, setCurrentContentType] = useState('');
  // State for uploaded content management
  const [uploadedVideos, setUploadedVideos] = useState<UploadedVideo[]>([]);
  const [uploadedStories, setUploadedStories] = useState<UploadedStory[]>([]);
  const [uploadedThoughts, setUploadedThoughts] = useState<UploadedThought[]>([]);
  const [uploadedPhotos, setUploadedPhotos] = useState<UploadedPhoto[]>([]);
  const [uploadedMoments, setUploadedMoments] = useState<UploadedMoment[]>([]);
  const [uploadedTextStories, setUploadedTextStories] = useState<UploadedTextStory[]>([]);
  // Content management moved to Profile page Manage tab.
  const [isUploading, setIsUploading] = useState(() => { try { return getUploadState().isUploading; } catch { return false; } });
  useEffect(() => {
    try { (window as any).__equyvoUploading = isUploading; } catch { /* ignore */ }
  }, [isUploading]);
  // Uploads no longer lock the whole app: only the Create page shows progress,
  // and navigation to other pages is allowed. The upload itself runs in the  // background and continues even if this page is unmounted, so progress is
  // never lost by navigating away.
  // (No body overflow lock, no global busy guard.)
  // Publish-progress bar state (exact byte progress from the upload runner).
  const [uploadProgress, setUploadProgress] = useState<{ pct: number; phase: UploadProgress['phase'] } | null>(() => { try { const s = getUploadState(); return s.progress ? { pct: s.progress.pct, phase: s.progress.phase as UploadProgress['phase'] } : null; } catch { return null; } });
  // Mirror local upload state into the global store so progress survives
  // navigation away from this page (uploads run in the background).
  useEffect(() => {
    setUploadState({ isUploading, progress: uploadProgress ? { pct: uploadProgress.pct, phase: String(uploadProgress.phase) } : null });
  }, [isUploading, uploadProgress]);
  // Hydrate from the global upload store so progress survives navigation away
  // from this page (the upload keeps running in the background).
  useEffect(() => {
    const us = getUploadState();
    if (us.isUploading) {
      setIsUploading(true);
      if (us.progress) setUploadProgress({ pct: us.progress.pct, phase: us.progress.phase as UploadProgress['phase'] });
    }
    const unsub = subscribeUpload((s) => {
      setIsUploading(s.isUploading);
      setUploadProgress(s.progress ? { pct: s.progress.pct, phase: s.progress.phase as UploadProgress['phase'] } : null);
    });
    const onDone = () => {
      // Never clobber an in-flight publish: the handler's own finally block
      // owns the reset. Resetting here mid-upload caused the progress bar /
      // loading widget to desync from the actual upload state.
      if (publishLockRef.current) return;
      setIsUploading(false);
      setUploadProgress(null);
      try { setUploadState({ isUploading: false, progress: null }); } catch {}
    };
    window.addEventListener('userPostCreated', onDone);
    window.addEventListener('contentCreated', onDone);
    return () => {
      unsub();
      window.removeEventListener('userPostCreated', onDone);
      window.removeEventListener('contentCreated', onDone);
    };
  }, []);  // Plan caps for pre-publish validation (size / length) + upgrade hints.
  const [planCaps, setPlanCaps] = useState<{ planLabel: string; maxUploadMB: number; maxVideoSec: number } | null>(null);
  const [uploadBoostMB, setUploadBoostMB] = useState<number>(0);
  const { entitlements: planEntitlements } = useEntitlements();
  const [livePortrait, setLivePortrait] = useState(false);
  const openScheduleModal = () => {
    if (!planEntitlements?.scheduling) {
      showError(IS_AMAZON_BUILD
        ? 'Content scheduling is not available.'
        : 'Content scheduling requires a Creator plan or higher. Upgrade to unlock.');
      return;
    }
    setShowScheduleModal(true);
  };
  // SINGLE-FLIGHT publish lock: every post/schedule/draft/live action runs at
  // most once even if the button is tapped repeatedly (dup-inducing tap
  // races all happened inside the async upload window).
  const publishLockRef = useRef(false);
  const cancelUploadRequestedRef = useRef(false);
  // Tracks publicIds of media that finished uploading in the current batch, so
  // a cancel can purge them from R2 (not just the in-flight multipart).
  const uploadedKeysForCancelRef = useRef<string[]>([]);
  // Active recording container (probed mimeType) + start time.
  const recorderMimeRef = useRef('');
  const recordingStartRef = useRef(0);
  // True while this screen owns a live broadcast; used by the unmount cleanup
  // so leaving/refreshing the page never leaves a phantom "live" flag.
  const liveActiveRef = useRef(false);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const liveRecorderRef = useRef<MediaRecorder | null>(null);
  // Live capture source, chosen by the user in the Go-Live dialog:
  //  camera = getUserMedia, screen = getDisplayMedia (OS/system consent picker).
  const [liveSourceDialogOpen, setLiveSourceDialogOpen] = useState(false);
  const [liveSource, setLiveSource] = useState<'camera' | 'screen'>('camera');
  // Full-screen live studio: 'choose' → camera or screen capture.
  const [liveStudioStage, setLiveStudioStage] = useState<'choose' | 'camera' | 'screen'>('choose');
  // Live uploads happen continuously in the background — never show a
  // percentage bar / loading overlay while a live session is being set up,
  // running, or having its replay uploaded.
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveNativeScreen, setLiveNativeScreen] = useState(false);

  // ── Broadcaster studio (YouTube/Twitch/Kick-grade live controls) ─────────
  // Streamer-side chat, uptime, audience and delivery health. The viewer-side
  // chat is the persistent comment ledger (LiveChatPanel), so everything the
  // host sees is also what the audience sees.
  const [liveChatOpen, setLiveChatOpen] = useState(true); // popping comments
  const [liveCommentsPanelOpen, setLiveCommentsPanelOpen] = useState(false); // full comments UI
  const [liveElapsed, setLiveElapsed] = useState(0);
  const [liveViewers, setLiveViewers] = useState(0);
  const [liveLatency, setLiveLatency] = useState<number | null>(null);
  const [liveRelayState, setLiveRelayState] = useState<'connecting' | 'live' | 'reconnecting' | 'offline'>('connecting');
  const [liveChunksSaved, setLiveChunksSaved] = useState(0);
  const [liveMicMuted, setLiveMicMuted] = useState(false);
  const [liveFacing, setLiveFacing] = useState<'user' | 'environment'>('user');
  const [liveTorchSupported, setLiveTorchSupported] = useState(false);
  const [liveTorch, setLiveTorch] = useState(false);
  const [liveCaptureScope, setLiveCaptureScope] = useState<'app' | 'screen'>('app');
  // Streamers often want their face on screen while sharing a game/app. When
  // enabled, the device camera is drawn as a PiP tile INSIDE the screen frame,
  // so it is part of the same recorded video and the same real-time relay.
  const [liveScreenPip, setLiveScreenPip] = useState(true);
  const [liveStudioMinimized, setLiveStudioMinimized] = useState(false);
  // Multi-camera vlog mode: main camera fills the screen, the other camera is
  // a tap-to-swap picture-in-picture window.
  const [liveDualCamera, setLiveDualCamera] = useState(false);
  const [liveMainFacing, setLiveMainFacing] = useState<'user' | 'environment'>('user');
  const [livePipFacing, setLivePipFacing] = useState<'user' | 'environment' | null>(null);
  const [livePreparing, setLivePreparing] = useState(false);
  const liveCameraStreamsRef = useRef<Record<'user' | 'environment', MediaStream | null>>({ user: null, environment: null });
  const liveCameraVideosRef = useRef<Record<'user' | 'environment', HTMLVideoElement | null>>({ user: null, environment: null });
  const liveAudioStreamRef = useRef<MediaStream | null>(null);
  const liveCompositeRafRef = useRef<number | null>(null);
  // Screen-share + camera PiP composition resources.
  const liveScreenPipVideoRef = useRef<HTMLVideoElement | null>(null);
  const liveScreenPipAudioRef = useRef<AudioContext | null>(null);
  const livePipDrawTimerRef = useRef<number | null>(null);
  const liveRawScreenRef = useRef<MediaStream | null>(null);
  // Camera feed shown in the studio window and recorded alongside a native
  // screen recording (the OS recorder only sees the screen, not our camera).
  const [liveCameraPreviewStream, setLiveCameraPreviewStream] = useState<MediaStream | null>(null);
  const liveCameraPreviewRef = useRef<HTMLVideoElement | null>(null);
  const liveExtraCameraStreamRef = useRef<MediaStream | null>(null);
  const liveExtraCameraRecorderRef = useRef<MediaRecorder | null>(null);
  const liveExtraCameraChunksRef = useRef<Blob[]>([]);
  const [liveNativeOverlayActive, setLiveNativeOverlayActive] = useState(false);
  const [liveNativeCameraReady, setLiveNativeCameraReady] = useState(false);
  const [liveCamOffset, setLiveCamOffset] = useState({ x: 0, y: 0 });
  const [liveCamExpanded, setLiveCamExpanded] = useState(false);
  const liveCamDragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  // Normalised camera-tile position, shared by the studio window and the
  // recorded video so the creator sees exactly what viewers get.
  const liveCamPosRef = useRef({ x: 0.03, y: 0.72 });
  const liveCamExpandedRef = useRef(false);
  const [liveScreenCamFacing, setLiveScreenCamFacing] = useState<'user' | 'environment'>('user');
  const liveScreenFacingRef = useRef<'user' | 'environment'>('user');

  const liveNativeBridge = () => (window as any)?.EquyvoLive;
  const stopFloatingOverlay = () => {
    setLiveNativeOverlayActive(false);
    try { liveNativeBridge()?.stopFloat?.(); } catch { /* ignore */ }
  };

  const onCamPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-cam-expand], [data-cam-rotate]')) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    liveCamDragRef.current = { x: e.clientX, y: e.clientY, ox: liveCamOffset.x, oy: liveCamOffset.y };
  };
  const onCamPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = liveCamDragRef.current;
    if (!d) return;
    const nx = d.ox + (e.clientX - d.x);
    const ny = d.oy + (e.clientY - d.y);
    setLiveCamOffset({ x: nx, y: ny });
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    liveCamPosRef.current = {
      x: Math.max(0, Math.min(0.95, (16 + nx) / w)),
      y: Math.max(0, Math.min(0.95, (h - (112 - ny) - 150) / h)),
    };
  };
  const onCamPointerUp = () => { liveCamDragRef.current = null; };

  /** Front / rear camera switch for the camera window during a screen live. */
  const rotateScreenCamera = async () => {
    const next: 'user' | 'environment' = liveScreenFacingRef.current === 'user' ? 'environment' : 'user';
    try {
      const ms = await ensureLiveCamera(next, next === 'user');
      liveScreenFacingRef.current = next;
      setLiveScreenCamFacing(next);
      setLiveCameraPreviewStream(ms);
    } catch {
      showError('Could not switch to the other camera.');
    }
  };

  const liveMainFacingRef = useRef<'user' | 'environment'>('user');
  const livePipFacingRef = useRef<'user' | 'environment' | null>(null);
  // Pre-live camera mirror inside the studio, matching the Camera capture tab.
  const [livePreviewReady, setLivePreviewReady] = useState(false);
  const [livePreviewError, setLivePreviewError] = useState('');
  const livePreviewStreamRef = useRef<MediaStream | null>(null);
  const livePreviewVideoRef = useRef<HTMLVideoElement | null>(null);
  // Track-disconnect / recorder-error cleanup calls the single-flight end
  // through a ref, so listeners never capture a stale handleEndLive.
  const liveEndHandlerRef = useRef<() => void>(() => {});
  const liveRollbackContentRef = useRef('');
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const liveContentIdRef = useRef('');
  const liveSourceRef = useRef<'camera' | 'screen'>('camera');
  // Progressive ("simultaneous") upload during the live session. Every chunk
  // goes through api.liveChunk, where the backend re-checks auth + session
  // ownership + moderation + caps before it is attached to the session.
  const liveChunkTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const liveChunkSeqRef = useRef(0);
  const liveChunkUploadingRef = useRef(false);
  const liveChunkChunksRef = useRef<Blob[]>([]);
  // Real-time relay (Durable Object WebSocket) for viewers watching now.
  const liveRelayRef = useRef<LiveRelay | null>(null);
  // Guards against a system-level stop event re-entering handleEndLive while
  // the first end sequence is still uploading/finalizing.
  const liveEndingRef = useRef(false);
  // Set when the host taps End while the studio is still starting. The async
  // start path checks this after every await so it can never publish a phantom
  // live session after the user already cancelled it.
  const liveStartCancelledRef = useRef(false);
  // Camera tab: live preview stream + recorder.
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraRecorderRef = useRef<MediaRecorder | null>(null);
  const cameraChunksRef = useRef<Blob[]>([]);
  const cameraTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const cameraMimeRef = useRef('');
  const cameraStartRef = useRef(0);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [cameraTorch, setCameraTorch] = useState(false);
  const [cameraTorchSupported, setCameraTorchSupported] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [cameraRecordSecs, setCameraRecordSecs] = useState(0);
  const [cameraMusicOnly, setCameraMusicOnly] = useState(false);
  const [cameraDest, setCameraDest] = useState<'story' | 'photo' | 'video' | 'moment' | 'thought'>('story');
  // Who can see new uploads: public (everyone), followers (followers-only).
  // Sent to the server with every post; the server enforces it for every
  // account on every device.
  const [contentVisibility, setContentVisibilityState] = useState<'public' | 'followers'>('public');

  // Auto-save draft (Gmail-style): restore any in-progress draft on mount and
  // persist the latest form state on unmount/navigation so an accidental swipe
  // never wipes what the user was writing.
  const draftRef = useRef<any>({});
  useEffect(() => {
    draftRef.current = { thoughtContent, photoCaption, videoCaption, momentContent, textStoryContent, liveTitle, liveDescription };
  });
  useEffect(() => {
    try {
      const raw = localStorage.getItem('equyvo_create_draft_autosave');
      if (raw) {
        const d = JSON.parse(raw);
        if (d.thoughtContent) setThoughtContent(d.thoughtContent);
        if (d.photoCaption) setPhotoCaption(d.photoCaption);
        if (d.videoCaption) setVideoCaption(d.videoCaption);
        if (d.momentContent) setMomentContent(d.momentContent);
        if (d.textStoryContent) setTextStoryContent(d.textStoryContent);
        if (d.liveTitle) setLiveTitle(d.liveTitle);
        if (d.liveDescription) setLiveDescription(d.liveDescription);
      }
    } catch { /* ignore */ }
  }, []);
  useEffect(() => {
    return () => {
      try { localStorage.setItem('equyvo_create_draft_autosave', JSON.stringify(draftRef.current || {})); } catch { /* ignore */ }
    };
  }, []);

  // Uploads are public ("Everyone") by default on every account, so a fresh
  // create session never silently defaults to a restricted audience.
  useEffect(() => {
    setContentVisibilityState('public');
  }, []);

  // Navigation / refresh ends a normal live cleanly. A NATIVE screen live is
  // different: the OS recorder and the floating camera window keep running
  // after the creator leaves Equyvo, so this cleanup must NOT stop them.
  useEffect(() => () => {
    try {
      let nativeScreenLive = false;
      const raw = localStorage.getItem('equyvo_active_live');
      if (raw) {
        const parsed = JSON.parse(raw);
        nativeScreenLive = parsed?.source === 'screen' && parsed?.relay === false;
      }
      if (!nativeScreenLive && (liveActiveRef.current || raw)) {
        localStorage.removeItem('equyvo_active_live');
        window.dispatchEvent(new CustomEvent('userWentOffline', { detail: {} }));
        void api.liveStop().catch(() => {});
      }
    } catch { /* ignore */ }
    try {
      if (liveRecorderRef.current && liveRecorderRef.current.state !== 'inactive') {
        liveRecorderRef.current.stop();
      }
    } catch { /* ignore */ }
    try { liveStreamRef.current?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    try { liveRawScreenRef.current?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    liveRawScreenRef.current = null;
    try { if (liveChunkTimerRef.current) clearInterval(liveChunkTimerRef.current); } catch { /* ignore */ }
    liveChunkTimerRef.current = null;
    try { liveRelayRef.current?.close(); } catch { /* ignore */ }
    liveRelayRef.current = null;
    releaseScreenPip();
    releaseExtraCamera();
    // The native overlay is deliberately left running for an active native
    // screen live; ending the live explicitly stops it.
    liveStreamRef.current = null;
    liveRecorderRef.current = null;
    liveActiveRef.current = false;
  }, []);

  // Render whatever is actually being captured — camera or the screen/app the
  // user picked in the system share picker — into the composer's live preview.
  useEffect(() => {
    const el = liveVideoRef.current;
    if (!el) return;
    try { el.srcObject = isRecording ? (stream || null) : null; } catch { /* ignore */ }
    return () => { try { el.srcObject = null; } catch { /* ignore */ } };
  }, [isRecording, stream, liveStudioMinimized]);

  // Mirror the device camera in its own studio window so the person recording
  // can see themselves while sharing their screen.
  useEffect(() => {
    const el = liveCameraPreviewRef.current;
    if (!el) return;
    try { el.srcObject = liveCameraPreviewStream; } catch { /* ignore */ }
    if (liveCameraPreviewStream) { try { void el.play().catch(() => {}); } catch { /* ignore */ } }
    return () => { try { el.srcObject = null; } catch { /* ignore */ } };
  }, [liveCameraPreviewStream, isRecording, liveStudioMinimized]);

  /** Studio mirror preview — a real camera feed, not a placeholder. */
  const stopLivePreview = useCallback(() => {
    try { livePreviewStreamRef.current?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    livePreviewStreamRef.current = null;
    try { if (livePreviewVideoRef.current) livePreviewVideoRef.current.srcObject = null; } catch { /* ignore */ }
    setLivePreviewReady(false);
  }, []);

  /** Stop raw camera streams + the composition loop (privacy indicator off). */
  const releaseLiveCameras = useCallback(() => {
    if (liveCompositeRafRef.current != null) {
      try { cancelAnimationFrame(liveCompositeRafRef.current); } catch { /* ignore */ }
      liveCompositeRafRef.current = null;
    }
    (['user', 'environment'] as const).forEach((facing) => {
      try { liveCameraStreamsRef.current[facing]?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
      liveCameraStreamsRef.current[facing] = null;
      try {
        const el = liveCameraVideosRef.current[facing];
        if (el) el.srcObject = null;
      } catch { /* ignore */ }
      liveCameraVideosRef.current[facing] = null;
    });
    liveAudioStreamRef.current = null;
    setLivePipFacing(null);
  }, []);

  /** Open (or reuse) a camera stream. Only the first stream carries audio. */
  const ensureLiveCamera = useCallback(async (
    facing: 'user' | 'environment',
    withAudio: boolean,
  ): Promise<MediaStream> => {
    const existing = liveCameraStreamsRef.current[facing];
    if (existing) return existing;
    const ms = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: withAudio
        ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        : false,
    } as any);
    liveCameraStreamsRef.current[facing] = ms;
    const el = document.createElement('video');
    el.srcObject = ms;
    el.muted = true;
    el.playsInline = true;
    el.autoplay = true;
    try { await el.play(); } catch { /* frame loop retries */ }
    liveCameraVideosRef.current[facing] = el;
    return ms;
  }, []);

  /** Composite the chosen cameras into ONE stream so the recorder and the
   *  real-time relay stay stable while the host flips or swaps the PiP view. */
  const buildLiveCompositeStream = useCallback((): MediaStream => {
    const canvas = document.createElement('canvas');
    const ratio = Math.max(0.5, Math.min(2.2, window.innerHeight / Math.max(1, window.innerWidth)));
    canvas.width = 720;
    canvas.height = Math.round(720 * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This device cannot compose live camera views.');
    if (typeof canvas.captureStream !== 'function') {
      throw new Error('This browser cannot record a composed live camera view. Update your app/browser and try again.');
    }

    const drawCover = (
      video: HTMLVideoElement, x: number, y: number, w: number, h: number, mirror: boolean,
    ) => {
      const vw = video.videoWidth || 1;
      const vh = video.videoHeight || 1;
      const scale = Math.max(w / vw, h / vh);
      const sw = Math.min(vw, w / scale);
      const sh = Math.min(vh, h / scale);
      const sx = (vw - sw) / 2;
      const sy = (vh - sh) / 2;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      if (mirror) {
        // Front camera mirrors only its own tile — the PiP stays unmirrored.
        ctx.translate(2 * x + w, y);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, sx, sy, sw, sh, x, y, w, h);
      ctx.restore();
    };

    const draw = () => {
      const W = canvas.width;
      const H = canvas.height;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      const main = liveCameraVideosRef.current[liveMainFacingRef.current];
      if (main && main.videoWidth) {
        drawCover(main, 0, 0, W, H, liveMainFacingRef.current === 'user');
      }
      const pipFacing = livePipFacingRef.current;
      const pip = pipFacing ? liveCameraVideosRef.current[pipFacing] : null;
      if (pipFacing && pip && pip.videoWidth) {
        // Keep this rectangle in sync with the tap-to-swap overlay in the UI:
        // right 3%, top 30%, width 30%, height 22% of the preview.
        const pw = Math.round(W * 0.30);
        const ph = Math.round(H * 0.22);
        const px = W - pw - Math.round(W * 0.03);
        const py = Math.round(H * 0.30);
        ctx.save();
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(px, py, pw, ph, 16);
        else ctx.rect(px, py, pw, ph);
        ctx.clip();
        drawCover(pip, px, py, pw, ph, pipFacing === 'user');
        ctx.restore();
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = Math.max(2, Math.round(W * 0.005));
        ctx.strokeRect(px, py, pw, ph);
      }
      liveCompositeRafRef.current = requestAnimationFrame(draw);
    };
    draw();

    const composed = canvas.captureStream(30);
    const audio = liveAudioStreamRef.current?.getAudioTracks()[0];
    if (audio) composed.addTrack(audio);
    return composed;
  }, []);

  /**
   * Screen share + own camera as a picture-in-picture tile. The camera is
   * opened through the existing camera helper (so it shares its privacy
   * cleanup), drawn INTO the same canvas the recorder and live relay use, and
   * its microphone is mixed with the screen audio. Viewers see one normal
   * video with the streamer's face in the corner.
   */
  const buildScreenWithCameraPip = useCallback(async (screen: MediaStream): Promise<MediaStream> => {
    const camera = await ensureLiveCamera('user', true);
    const camVideo = liveCameraVideosRef.current.user;
    if (!camVideo) throw new Error('Camera preview is unavailable.');

    const screenVideo = document.createElement('video');
    screenVideo.srcObject = screen;
    screenVideo.muted = true;
    screenVideo.playsInline = true;
    screenVideo.autoplay = true;
    try { await screenVideo.play(); } catch { /* the draw loop retries */ }
    liveScreenPipVideoRef.current = screenVideo;

    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This device cannot compose a camera PiP view.');

    const draw = () => {
      const W = canvas.width;
      const H = canvas.height;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      // Fit the FULL shared surface (letterboxed) so nothing the streamer
      // shares is cropped out of the recording.
      if (screenVideo.videoWidth && screenVideo.videoHeight) {
        // Fill the whole frame so the camera tile sits INSIDE the screen
        // video, never beside it as a second panel.
        const scale = Math.max(W / screenVideo.videoWidth, H / screenVideo.videoHeight);
        const dw = screenVideo.videoWidth * scale;
        const dh = screenVideo.videoHeight * scale;
        ctx.drawImage(screenVideo, (W - dw) / 2, (H - dh) / 2, dw, dh);
      }
      const activeCam = liveCameraVideosRef.current[liveScreenFacingRef.current] || camVideo;
      if (activeCam.videoWidth && activeCam.videoHeight && liveCamExpandedRef.current) {
        // Expanded: the camera replaces the screen in the recorded video too.
        // Drawn as-is — no flipping, so the recording is never an inverse view.
        ctx.drawImage(activeCam, 0, 0, W, H);
      } else if (activeCam.videoWidth && activeCam.videoHeight) {
        const pw = Math.round(W * 0.24);
        const ph = Math.round(pw * (activeCam.videoHeight / activeCam.videoWidth));
        const pos = liveCamPosRef.current;
        const px = Math.max(0, Math.min(W - pw, Math.round(W * pos.x)));
        const py = Math.max(0, Math.min(H - ph, Math.round(H * pos.y)));
        ctx.save();
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(px, py, pw, ph, 18);
        else ctx.rect(px, py, pw, ph);
        ctx.clip();
        ctx.drawImage(activeCam, px, py, pw, ph);
        ctx.restore();
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.lineWidth = Math.max(3, Math.round(W * 0.004));
        ctx.strokeRect(px, py, pw, ph);
      }
    };
    draw();
    // A timer keeps pushing REAL camera frames even when the screen share has
    // moved to another app/window and requestAnimationFrame is throttled.
    // (rAF froze the camera tile into a single still image in that case.)
    if (livePipDrawTimerRef.current != null) window.clearInterval(livePipDrawTimerRef.current);
    livePipDrawTimerRef.current = window.setInterval(() => {
      try { draw(); } catch { /* skip a bad frame */ }
    }, 40);

    const composed = canvas.captureStream(30);
    // Mix screen audio + camera mic into ONE audio track: MediaRecorder and
    // the relay both expect a single audio stream, not two competing tracks.
    try {
      const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (Ctx && (screen.getAudioTracks().length || camera.getAudioTracks().length)) {
        const ac: AudioContext = new Ctx();
        liveScreenPipAudioRef.current = ac;
        const dest = ac.createMediaStreamDestination();
        for (const track of [...screen.getAudioTracks(), ...camera.getAudioTracks()]) {
          try { ac.createMediaStreamSource(new MediaStream([track])).connect(dest); } catch { /* skip a dead track */ }
        }
        dest.stream.getAudioTracks().forEach((t) => composed.addTrack(t));
      }
    } catch { /* video PiP still works without mixed audio */ }
    return composed;
  }, [ensureLiveCamera]);

  /** Open the device camera for a native screen recording and record it in
   *  parallel, so it can be added to the saved video afterwards. */
  const startExtraCameraRecording = async () => {
    if (!liveScreenPip || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const ms = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 360 } },
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      liveExtraCameraStreamRef.current = ms;
      setLiveCameraPreviewStream(ms);
      liveExtraCameraChunksRef.current = [];
      const rec = startRecorder(ms, 1000);
      rec.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) liveExtraCameraChunksRef.current.push(event.data);
      };
      liveExtraCameraRecorderRef.current = rec;
    } catch {
      showError('Could not add your camera — continuing with the screen only.');
    }
  };

  function releaseExtraCamera() {
    try {
      if (liveExtraCameraRecorderRef.current && liveExtraCameraRecorderRef.current.state !== 'inactive') {
        liveExtraCameraRecorderRef.current.stop();
      }
    } catch { /* ignore */ }
    liveExtraCameraRecorderRef.current = null;
    try { liveExtraCameraStreamRef.current?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    liveExtraCameraStreamRef.current = null;
    setLiveCameraPreviewStream(null);
  }

  /** Add the separately recorded camera into the screen recording so the
   *  saved replay shows both. Never fails the publish: returns the original
   *  screen recording if combining is not possible on this device. */
  const composeRecordingsWithCamera = async (screenBlob: Blob): Promise<Blob> => {
    const chunks = liveExtraCameraChunksRef.current.slice();
    if (!chunks.length) return screenBlob;
    let screenUrl = '';
    let cameraUrl = '';
    try {
      const cameraBlob = new Blob(chunks, { type: (chunks[0] as Blob).type || 'video/webm' });
      screenUrl = URL.createObjectURL(screenBlob);
      cameraUrl = URL.createObjectURL(cameraBlob);
      const waitReady = (v: HTMLVideoElement) => new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('media timeout')), 10000);
        v.onloadeddata = () => { clearTimeout(timer); resolve(); };
        v.onerror = () => { clearTimeout(timer); reject(new Error('media error')); };
      });
      const screenVideo = document.createElement('video');
      screenVideo.src = screenUrl; screenVideo.muted = true; screenVideo.playsInline = true; screenVideo.preload = 'auto';
      const camVideo = document.createElement('video');
      camVideo.src = cameraUrl; camVideo.muted = true; camVideo.playsInline = true; camVideo.preload = 'auto';
      await Promise.all([waitReady(screenVideo), waitReady(camVideo)]);

      const canvas = document.createElement('canvas');
      canvas.width = 1280; canvas.height = 720;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas unavailable');
      const W = canvas.width; const H = canvas.height;
      const draw = () => {
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
        if (screenVideo.videoWidth) {
          const s = Math.max(W / screenVideo.videoWidth, H / screenVideo.videoHeight);
          const dw = screenVideo.videoWidth * s; const dh = screenVideo.videoHeight * s;
          ctx.drawImage(screenVideo, (W - dw) / 2, (H - dh) / 2, dw, dh);
        }
        if (camVideo.videoWidth && liveCamExpandedRef.current) {
          ctx.drawImage(camVideo, 0, 0, W, H);
        } else if (camVideo.videoWidth) {
          const pw = Math.round(W * 0.24);
          const ph = Math.round(pw * (camVideo.videoHeight / camVideo.videoWidth));
          const pos = liveCamPosRef.current;
          const px = Math.max(0, Math.min(W - pw, Math.round(W * pos.x)));
          const py = Math.max(0, Math.min(H - ph, Math.round(H * pos.y)));
          ctx.save(); ctx.beginPath();
          if (typeof ctx.roundRect === 'function') ctx.roundRect(px, py, pw, ph, 18);
          else ctx.rect(px, py, pw, ph);
          ctx.clip(); ctx.drawImage(camVideo, px, py, pw, ph); ctx.restore();
          ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 4; ctx.strokeRect(px, py, pw, ph);
        }
      };
      draw();
      const timer = setInterval(draw, 33);
      const composed = canvas.captureStream(30);

      // Keep the camera microphone in the final video (screen audio is
      // preserved by the original recorder where the platform provides it).
      let audioTracks: MediaStreamTrack[] = [];
      try {
        const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
        const cameraAudio = (liveExtraCameraStreamRef.current?.getAudioTracks() || []).filter((t) => t.readyState === 'live');
        if (Ctx && cameraAudio.length) {
          const ac: AudioContext = new Ctx();
          const dest = ac.createMediaStreamDestination();
          ac.createMediaStreamSource(new MediaStream(cameraAudio)).connect(dest);
          audioTracks = dest.stream.getAudioTracks();
        }
      } catch { /* video is still usable without camera audio */ }

      const mime = pickRecorderMime() || 'video/webm';
      const rec = new MediaRecorder(new MediaStream([...composed.getVideoTracks(), ...audioTracks]), { mimeType: mime });
      const out: Blob[] = [];
      const done = new Promise<Blob>((resolve) => {
        rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) out.push(e.data); };
        rec.onstop = () => resolve(new Blob(out, { type: mime.split(';')[0] }));
      });
      rec.start(1000);
      try { await screenVideo.play(); } catch { /* ignore */ }
      try { await camVideo.play(); } catch { /* ignore */ }
      await new Promise<void>((resolve) => {
        const check = setInterval(() => {
          if (screenVideo.ended && camVideo.ended) { clearInterval(check); resolve(); }
        }, 200);
        setTimeout(() => { clearInterval(check); resolve(); }, 10 * 60 * 1000);
      });
      rec.stop();
      const result = await done;
      clearInterval(timer);
      return result.size > 0 ? result : screenBlob;
    } catch {
      return screenBlob;
    } finally {
      try { if (screenUrl) URL.revokeObjectURL(screenUrl); } catch { /* ignore */ }
      try { if (cameraUrl) URL.revokeObjectURL(cameraUrl); } catch { /* ignore */ }
    }
  };

  function releaseScreenPip() {
    if (livePipDrawTimerRef.current != null) {
      try { window.clearInterval(livePipDrawTimerRef.current); } catch { /* ignore */ }
      livePipDrawTimerRef.current = null;
    }
    if (liveCompositeRafRef.current != null) {
      try { cancelAnimationFrame(liveCompositeRafRef.current); } catch { /* ignore */ }
      liveCompositeRafRef.current = null;
    }
    try { if (liveScreenPipVideoRef.current) liveScreenPipVideoRef.current.srcObject = null; } catch { /* ignore */ }
    liveScreenPipVideoRef.current = null;
    try { void liveScreenPipAudioRef.current?.close(); } catch { /* ignore */ }
    liveScreenPipAudioRef.current = null;
  }

  useEffect(() => {
    if (!liveSourceDialogOpen || liveStudioStage !== 'camera' || isRecording) {
      stopLivePreview();
      return;
    }
    let cancelled = false;
    setLivePreviewError('');
    (async () => {
      try {
        const ms = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: liveFacing }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) {
          ms.getTracks().forEach((t) => t.stop());
          return;
        }
        livePreviewStreamRef.current = ms;
        const el = livePreviewVideoRef.current;
        if (el) {
          el.srcObject = ms;
          try { await el.play(); } catch { /* user gesture resumes it */ }
        }
        const caps = (ms.getVideoTracks()[0]?.getCapabilities?.() || {}) as { torch?: boolean };
        setLiveTorchSupported(!!caps.torch);
        setLivePreviewReady(true);
      } catch (e) {
        if (cancelled) return;
        setLivePreviewError(
          e instanceof Error && e.name === 'NotAllowedError'
            ? 'Camera access denied. Allow it in your device settings, then try again.'
            : 'Camera preview could not start. You can still begin the live and allow access when asked.',
        );
      }
    })();
    return () => { cancelled = true; stopLivePreview(); };
  }, [liveSourceDialogOpen, liveStudioStage, liveFacing, isRecording, stopLivePreview]);

  // Live uptime is driven by the same clock as the replay recorder, so the
  // badge can never disagree with the saved video duration.
  useEffect(() => {
    if (!isRecording) { setLiveElapsed(0); return; }
    const tick = () => setLiveElapsed(Math.max(1, Math.round((Date.now() - (recordingStartRef.current || Date.now())) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [isRecording]);

  // Delivery health follows the real network state, not just the WebSocket.
  useEffect(() => {
    const onOffline = () => { if (liveActiveRef.current) setLiveRelayState('offline'); };
    const onOnline = () => { if (liveActiveRef.current) setLiveRelayState('reconnecting'); };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  // Safety net: never leave FLAG_SECURE armed if the composer unmounts while a
  // native screen live is still running (navigation, crash recovery, reload).
  useEffect(() => () => {
    try { (window as any)?.EquyvoLive?.setSecure?.(false); } catch { /* ignore */ }
  }, []);

  // Load everything this account ever published into management, so the
  // thumbnail/delete/privacy controls exist for all uploads on any device.
  // (The in-session lists alone vanish on reload.)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stored = localStorage.getItem('equyvo_cognito_user');
        const uid = stored ? (JSON.parse(stored)?.id || '') : '';
        if (!uid) return;
        const { data, error } = await api.getUserContent(uid);
        if (cancelled || error || !data || typeof data !== 'object') return;
        const d = data as { posts?: any[]; thoughts?: any[]; stories?: any[]; moments?: any[] };
        const toDate = (v: unknown): Date => {
          const dt = v ? new Date(String(v)) : new Date();
          return isNaN(dt.getTime()) ? new Date() : dt;
        };
        const num = (v: unknown): number => {
          const n = Number(v);
          return Number.isFinite(n) ? n : 0;
        };
        const isPriv = (item: any): boolean =>
          false;
        const lower = (v: unknown): string => String(v || '').toLowerCase();
        const videos: UploadedVideo[] = (d.posts || [])
          .filter((p) => lower(p?.type) === 'video')
          .map((p: any, i: number) => ({
            id: String(p.id ?? `srv-video-${i}`),
            title: String(p.content || p.title || 'Video'),
            fileName: '',
            fileSize: 0,
            duration: String(p.duration || ''),
            thumbnail: String(p.thumbnail || ''),
            videoUrl: String(p.videoUrl || p.media || ''),
            publicId: String(p.publicId || ''),
            resourceType: String(p.resourceType || ''),
            uploadDate: toDate(p.createdAt || p.created_at),
            isPrivate: false,
            views: num(p.views),
            likes: num(p.likes),
            comments: num(p.comments),
            shares: num(p.shares),
            watchTime: 0,
            engagement: 0,
          }));
        const photos: UploadedPhoto[] = (d.posts || [])
          .filter((p) => ['photo', 'image'].includes(lower(p?.type)))
          .map((p: any, i: number) => ({
            id: String(p.id ?? `srv-photo-${i}`),
            fileName: '',
            fileSize: 0,
            thumbnail: String(p.thumbnail || p.image || p.media || ''),
            caption: String(p.content || ''),
            mediaType: (lower(p.mediaType) === 'video' ? 'video' : 'image') as 'image' | 'video',
            videoUrl: String(p.videoUrl || ''),
            publicId: String(p.publicId || ''),
            resourceType: String(p.resourceType || ''),
            uploadDate: toDate(p.createdAt || p.created_at),
            isPrivate: false,
            views: num(p.views),
            likes: num(p.likes),
            comments: num(p.comments),
            shares: num(p.shares),
          }));
        const stories: UploadedStory[] = (d.stories || [])
          .filter((s) => lower(s?.type || 'story') !== 'text-story')
          .map((s: any, i: number) => {
            const isVid = lower(s.mediaType) === 'video' || !!s.videoUrl;
            return {
              id: String(s.id ?? `srv-story-${i}`),
              type: (isVid ? 'video' : 'image') as 'image' | 'video',
              fileName: '',
              fileSize: 0,
              duration: isVid ? String(s.duration || '0:15') : undefined,
              thumbnail: String(s.thumbnail || ''),
              publicId: String(s.publicId || ''),
              resourceType: String(s.resourceType || ''),
              uploadDate: toDate(s.createdAt || s.created_at),
              isPrivate: false,
              views: num(s.views),
              likes: num(s.likes),
              comments: num(s.comments),
              shares: num(s.shares),
              expiresAt: new Date(toDate(s.createdAt || s.created_at).getTime() + 24 * 60 * 60 * 1000),
            };
          });
        const textStories: UploadedTextStory[] = (d.stories || [])
          .filter((s) => lower(s?.type) === 'text-story')
          .map((s: any, i: number) => {
            const at = toDate(s.createdAt || s.created_at);
            return {
              id: String(s.id ?? `srv-text-${i}`),
              content: String(s.content || ''),
              backgroundColor: String(s.backgroundColor || s.background || '#000000'),
              textColor: String(s.textColor || s.color || '#FFFFFF'),
              chatWithAudience: s.chatWithAudience === true || s.chat_with_audience === true,
              chatPrompt: String(s.chatPrompt || s.chat_prompt || 'Chat with your creator'),
              boxColor: (s.boxColor || s.box_color) as any,
              thumbnail: String(s.thumbnail || s.image || ''),
              uploadDate: at,
              isPrivate: false,
              views: num(s.views),
              likes: num(s.likes),
              comments: num(s.comments),
              shares: num(s.shares),
              expiresAt: new Date(at.getTime() + 24 * 60 * 60 * 1000),
            };
          });
        const moments: UploadedMoment[] = (d.moments || [])
          .map((m: any, i: number) => {
            const isVid = lower(m.mediaType) === 'video' || !!m.videoUrl;
            return {
              id: String(m.id ?? `srv-moment-${i}`),
              fileName: '',
              fileSize: 0,
              thumbnail: String(m.thumbnail || ''),
              mediaType: (isVid ? 'video' : 'image') as 'image' | 'video',
              videoUrl: String(m.videoUrl || ''),
              publicId: String(m.publicId || ''),
              resourceType: String(m.resourceType || ''),
              content: String(m.content || ''),
              uploadDate: toDate(m.createdAt || m.created_at),
              isPrivate: false,
              views: num(m.views),
              likes: num(m.likes),
              comments: num(m.comments),
            };
          });
        const thoughts: UploadedThought[] = (d.thoughts || [])
          .map((t: any, i: number) => {
            const mediaArr = Array.isArray(t.mediaItems)
              ? t.mediaItems
              : Array.isArray(t.media)
                ? t.media
                : typeof t.media === 'string' && t.media
                  ? [{ type: t.mediaType === 'video' ? 'video' : 'photo', url: t.media, thumbnail: t.thumbnail }]
                  : [];
            const firstMedia = mediaArr[0] as { type?: string; url?: string; thumbnail?: string } | undefined;
            const videoUrl = firstMedia?.type === 'video' ? String(firstMedia.url || '') : String(t.videoUrl || '');
            const image = firstMedia && firstMedia.type !== 'video'
              ? String(firstMedia.url || firstMedia.thumbnail || '')
              : String(t.image || t.image_url || t.thumbnail || '');
            const mediaUrl = String(t.mediaUrl || videoUrl || image || '');
            return {
              id: String(t.id ?? `srv-thought-${i}`),
              content: String(t.content || ''),
              hasMedia: !!(mediaUrl || t.thumbnail),
              mediaType: (videoUrl ? 'video' : mediaUrl ? 'image' : undefined) as 'image' | 'video' | undefined,
              mediaUrl: mediaUrl || undefined,
              thumbnail: String(t.thumbnail || image || '') || undefined,
              publicId: String(t.publicId || ''),
              resourceType: String(t.resourceType || ''),
              uploadDate: toDate(t.createdAt || t.created_at),
              isPrivate: false,
              views: num(t.views),
              likes: num(t.likes ?? t.likes_count),
              comments: num(t.comments ?? t.comments_count),
              shares: num(t.shares ?? t.shares_count),
              reacts: num(t.reacts ?? t.reacts_count),
            };
          });
        if (cancelled) return;
        function mergeById<T extends { id: string }>(prev: T[], incoming: T[]): T[] {
          if (!incoming.length) return prev;
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...incoming.filter((x) => !seen.has(x.id))];
        }
        setUploadedVideos((prev) => mergeById(prev, videos));
        setUploadedPhotos((prev) => mergeById(prev, photos));
        setUploadedStories((prev) => mergeById(prev, stories));
        setUploadedTextStories((prev) => mergeById(prev, textStories));
        setUploadedMoments((prev) => mergeById(prev, moments));
        setUploadedThoughts((prev) => mergeById(prev, thoughts));
        // Content management now lives on the Profile page Manage tab.
      } catch {
        /* offline: session items still work */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Live plan caps for pre-publish validation: loaded once so oversized /
  // over-length files are refused BEFORE any bytes move, with an upgrade
  // hint instead of a server 413 at the end of a long upload.
  useEffect(() => {
    let alive = true;
    try {
      api.getUsage().then(({ data, error }) => {
        if (!alive || error || !data) return;
        setPlanCaps({
          planLabel: (data as any).planLabel || 'your plan',
          maxUploadMB: Number((data as any).maxUploadMB) || 0,
          maxVideoSec: Number((data as any).maxVideoSec) || 0,
        });
      }).catch(() => { /* caps stay null → server remains the hard gate */ });
    } catch { /* ignore */ }
    return () => { alive = false; };
  }, []);

  // Rewarded upload boost (500MB for 24h after a completed real ad).
  useEffect(() => {
    let alive = true;
    const applyBoost = (boost: { active?: boolean; maxUploadMB?: number } | null | undefined) => {
      const mb = Number(boost?.maxUploadMB || 0);
      setUploadBoostMB(boost?.active && mb > 0 ? mb : 0);
    };
    const onBoostChanged = (event: Event) => {
      if (alive) applyBoost((event as CustomEvent).detail);
    };
    window.addEventListener('rewardedUploadBoostChanged', onBoostChanged);
    (async () => {
      try {
        const token = ((): string | null => { try { return localStorage.getItem('equyvo_cognito_token'); } catch { return null; } })();
        const r = await fetch('/api/rewards/upload-boost', { method: 'GET', headers: token ? { Authorization: 'Bearer ' + token } : {} });
        if (!r.ok) return;
        const j = await r.json();
        if (alive) applyBoost(j?.data);
      } catch { /* ignore */ }
    })();
    return () => {
      alive = false;
      window.removeEventListener('rewardedUploadBoostChanged', onBoostChanged);
    };
  }, []);


  // Persist scheduled/drafts across sessions (IndexedDB, survives app kills).
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [s, d] = await Promise.all([loadScheduled(), loadDrafts()]);
        if (!alive) return;
        setScheduledPosts((s || []).map((p: any) => ({
          ...p,
          scheduledTime: p?.scheduledTime instanceof Date ? p.scheduledTime : new Date(p?.scheduledTime || Date.now()),
          status: p?.status || 'scheduled',
        })));
        setDraftPosts((d || []).map((p: any) => ({
          ...p,
          createdAt: p?.createdAt instanceof Date ? p.createdAt : new Date(p?.createdAt || Date.now()),
        })));
      } catch { /* ignore */ }
      if (alive) setStoreReady(true);
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!storeReady) return;
    void saveScheduled(scheduledPosts);
  }, [scheduledPosts, storeReady]);

  useEffect(() => {
    if (!storeReady) return;
    void saveDrafts(draftPosts);
  }, [draftPosts, storeReady]);

  // Type definitions for scheduled and draft posts
  interface ScheduledPost {
    id: string;
    type: string;
    content: any;
    scheduledTime: Date;
    status: 'scheduled' | 'posted' | 'failed';
  }

  interface DraftPost {
    id: string;
    type: string;
    content: any;
    createdAt: Date;
  }

  interface UploadedVideo {
    id: string;
    title: string;
    fileName: string;
    fileSize: number;
    duration: string;
    thumbnail: string;
    videoUrl?: string;
    publicId?: string;
    resourceType?: string;
    r2Key?: string;
    uploadDate: Date;
    isPrivate: boolean;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    watchTime: number;
    engagement: number;
  }

  interface UploadedStory {
    id: string;
    type: 'image' | 'video';
    fileName: string;
    fileSize: number;
    duration?: string;
    thumbnail: string;
    publicId?: string;
    resourceType?: string;
    r2Key?: string;
    uploadDate: Date;
    isPrivate: boolean;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    expiresAt: Date;
  }

  interface UploadedThought {
    id: string;
    content: string;
    hasMedia: boolean;
    mediaType?: 'image' | 'video';
    mediaUrl?: string;
    thumbnail?: string;
    publicId?: string;
    resourceType?: string;
    r2Key?: string;
    uploadDate: Date;
    isPrivate: boolean;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    reacts: number;
  }

  interface UploadedPhoto {
    id: string;
    fileName: string;
    fileSize: number;
    thumbnail: string;
    caption: string;
    mediaType?: 'image' | 'video';
    videoUrl?: string;
    duration?: number;
    publicId?: string;
    resourceType?: string;
    r2Key?: string;
    uploadDate: Date;
    isPrivate: boolean;
    views: number;
    likes: number;
    comments: number;
    shares: number;
  }

  interface UploadedMoment {
    id: string;
    fileName: string;
    fileSize: number;
    thumbnail: string;
    mediaType?: 'image' | 'video';
    videoUrl?: string;
    publicId?: string;
    resourceType?: string;
    r2Key?: string;
    content: string;
    uploadDate: Date;
    isPrivate: boolean;
    views: number;
    likes: number;
    comments: number;
  }

  interface UploadedTextStory {
    id: string;
    content: string;
    backgroundColor: string;
    textColor: string;
    thumbnail?: string;
    chatWithAudience?: boolean;
    chatPrompt?: string;
    isPoll?: boolean;
    pollOptions?: string[];
    boxColor?: 'auto' | 'white' | 'black';
    uploadDate: Date;
    isPrivate: boolean;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    expiresAt: Date;
  }

  function getThumbnailFromUpload(result: { secureUrl: string; resourceType: string; variants?: { thumbnail?: string } | null } | null | undefined): string {
  if (!result?.secureUrl) return '';
  // Server-computed thumbnail wins when available.
  if (result.variants?.thumbnail) return result.variants.thumbnail;
  if (result.resourceType === 'image') return result.secureUrl;
  // Hosted video: derive a lightweight poster when the URL pattern allows
  // it — otherwise return '' so UI falls back to the <video> element.
  if (result.secureUrl.includes('res.cloudinary.com/')) {
    return result.secureUrl.replace('/video/upload/', '/video/upload/w_400,f_auto/').replace(/\.[^.]+$/, '.jpg');
  }
  return '';
}

  // ---- Plan-aware pre-validation + shared upload runner ---------------------
  const CAP_MB = (n: number) => n * 1024 * 1024;

  /** '' when within plan caps, otherwise the upgrade-flavoured reason. */
  const checkPlanCap = (file: File | Blob, kindLabel: string): string => {
    const caps = planCaps;
    const effectiveMax = Math.max(caps?.maxUploadMB || 0, uploadBoostMB || 0);
    if (effectiveMax && file.size > CAP_MB(effectiveMax)) {
      const label = uploadBoostMB > (caps?.maxUploadMB || 0) ? 'rewarded boost' : (caps?.planLabel || 'your plan');
      return IS_AMAZON_BUILD
        ? `${kindLabel} is ${Math.round(file.size / (1024 * 1024))}MB - the maximum is ${effectiveMax}MB per file.`
        : `${kindLabel} is ${Math.round(file.size / (1024 * 1024))}MB - ${label} allows up to ${effectiveMax}MB per file. Upgrade for higher limits.`;
    }
    return '';
  };

  /**
   * Shared upload runner: sequential (one network transfer at a time — a
   * batch of large videos can never interleave into memory), reports exact
   * byte progress into the publish bar, encodes duration for R2 chunk
   * sessions, and never lets a single failed file abort the batch.
   */
  const runUpload = async (
    raw: File | Blob,
    folder: string,
    slot: { index: number; count: number },
    hint?: string,
  ): Promise<UploadResult | null> => {
    try {
      const isVideo = isVideoFile(raw);
      let duration: number | undefined;
      try { duration = isVideo ? (await probeVideoDuration(raw)) : undefined; } catch { duration = undefined; }
      const onProgress = (p: UploadProgress) => {
        let nextPct = 1;
        const nextPhase: UploadProgress['phase'] = p.phase;
        if (p.phase === 'done') {
          nextPct = 100;
        } else if (slot.count > 1) {
          const span = 1 / slot.count;
          const frac = p.total > 0 ? Math.max(0, Math.min(1, p.loaded / p.total)) : 0;
          // Reserve 100% for the very last file completing.
          const cap = (slot.index === slot.count - 1) ? 99 : 99;
          nextPct = Math.max(1, Math.min(cap, Math.round((slot.index + frac) * span * 100)));
        } else {
          nextPct = Math.max(1, Math.min(99, p.total > 0 ? Math.round((p.loaded / p.total) * 100) : 50));
        }
        setUploadProgress({ phase: nextPhase, pct: nextPct });
        try { setUploadState({ isUploading: true, progress: { pct: nextPct, phase: String(nextPhase) } }); } catch {}
      };
      const doUpload = async () => {
        const { data, error } = await api.uploadFile(raw, folder, onProgress, { duration });
        if (error) throw new Error(error);
        const isLast = slot.index === slot.count - 1;
        const donePct = slot.count > 1
          ? (isLast ? 100 : Math.max(1, Math.min(99, Math.round(((slot.index + 1) / slot.count) * 100))))
          : 100;
        setUploadProgress(slot.count > 1
          ? { phase: isLast ? 'done' : 'uploading', pct: donePct }
          : { phase: 'done', pct: 100 });
        try { setUploadState({ isUploading: true, progress: { pct: donePct, phase: slot.count > 1 ? 'uploading' : 'done' } }); } catch {}
        try { if (data && (data as any).publicId) uploadedKeysForCancelRef.current.push(String((data as any).publicId)); } catch {}
        return data || null;
      };
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (attempt > 0) await new Promise((r) => setTimeout(r, 300 * attempt));
          const res = await doUpload();
          return res;
        } catch (err) {
          lastErr = err;
          if (cancelUploadRequestedRef.current || (err instanceof Error && /cancel/i.test(err.message))) {
            // User cancelled — do not retry or spam an error toast.
            setUploadProgress(null);
            return null;
          }
          // Keep retrying transient failures; surface the last error only after all attempts.
        }
      }
      if (cancelUploadRequestedRef.current) {
        setUploadProgress(null);
        return null;
      }
      setUploadProgress(null);
      const msg = lastErr instanceof Error ? lastErr.message : 'Upload failed';
      if (!hint) showError(msg);
      else showError(`${hint}: ${msg}`);
      return null;
  } catch (e) { /* outer safety */ }
  };

  const handleCancelUpload = async () => {
    if (!window.confirm('Cancel the current upload? The uploaded part will be removed.')) return;
    cancelUploadRequestedRef.current = true;
    try { await api.cancelUpload(); } catch { /* ignore */ }
    // Purge already-completed uploads from R2/storage so cancel is honest.
    try {
      const ids = [...uploadedKeysForCancelRef.current];
      if (ids.length) await api.purgeUpload({ publicIds: ids });
    } catch { /* best-effort */ }
    uploadedKeysForCancelRef.current = [];
    setIsUploading(false);
    setUploadProgress(null);
    try { setUploadState({ isUploading: false, progress: null }); } catch {}
  };

  // Shared helper: persist content to API, index for search, update localStorage, notify other pages
// STRICT type routing: each type is written to exactly ONE collection so a
// photo can never leak into Moments and a moment never leaks into Thoughts.
  async function persistContent(content: Record<string, unknown>) {
    // One canonical text value: a dedicated description always wins over a
    // caption/title, but legacy callers that only send `content` still work.
    const caption = String(content.content || content.caption || '');
    const description = String(content.description ?? (caption || content.title || ''));
    const title = String(content.title || caption || '').slice(0, 160);
    content.description = description;
    if (!content.title && title) content.title = title;
    // Extract #hashtags from the whole text so they are indexed for
    // search and discoverability, not just left inline in the text.
    if (!Array.isArray(content.tags)) {
      const text = `${caption} ${description}`;
      const tags = Array.from(new Set((text.match(/#[\w]+/g) || []).map((t) => t.slice(1).toLowerCase())));
      if (tags.length) content.tags = tags;
    }
    // Real author identity: profile edits (name/avatar) are stamped onto
    // every upload so feeds show the authentic user, never a stale name.
    const author = await resolveCurrentAuthor();
    const authorName = pickDisplayName(author.username, author.userId, content.user, content.creator);
    const postData = {
      ...content,
      // The SHA-256 byte fingerprint from when the file was picked. The server
      // enforces the exact-file uniqueness rule at publish time too (defence
      // in depth), so a failed pre-check can never create a second copy.
      contentHash: contentHashOf(content) || (content as any).contentHash || undefined,
      userId: author.userId || undefined,
      user: authorName,
      creator: pickDisplayName(content.creator, authorName),
      avatar: (content.avatar as string) || author.avatar,
      // Per-upload audience chosen in the UI; the server enforces it for
      // every account on every device (private accounts default sensibly).
      visibility: (content.visibility as string) || contentVisibility,
      time: 'just now',
      createdAt: new Date().toISOString(),
    };
    const type = (content.type as string) || 'post';
    // Surface the API result so callers can surface auth/quota errors instead
    // of silently showing "success" while only localStorage was updated.
    let persistError: string | null = null;
    try {
      if (type === 'story' || type === 'text-story') {
        const { error } = await api.createStory(postData);
        if (error) persistError = error;
      } else if (type === 'thought') {
        const { error } = await api.createThought(postData);
        if (error) persistError = error;
      } else if (type === 'moment') {
        const { error } = await api.createMoment(postData);
        if (error) persistError = error;
      } else {
        const { error } = await api.createPost(postData);
        if (error) persistError = error;
      }
      if (!persistError) {
        markHasRealContent();
      } else {
        console.error('Failed to persist to API:', persistError);
        if (isDuplicateError(persistError)) {
          // The file slipped past the picker check (e.g. offline). The server
          // refused it; make sure the optimistic local copy is tombstoned so
          // it vanishes from every feed instead of showing a phantom duplicate.
          markDeletedLocally(content.id, type);
          showError('This exact file is already on Equyvo. Post a different file instead.');
        }
      }
    } catch (err) {
      persistError = err instanceof Error ? err.message : 'persist failed';
      console.error('Failed to persist to API:', err);
    }
    try {
      // Index with full media so Discover/Search/Thoughts render correctly.
      // thumbnail stays an IMAGE (never a video URL); videoUrl/imageUrl carry
      // the playable/full-res assets separately.
      const thumbCandidate = (content.thumbnail || content.image || '') as string;
      const mediaStr = typeof content.media === 'string' ? (content.media as string) : '';
      const { error: indexError } = await api.indexContent({
        id: content.id as string,
        title: (String(content.title || caption || type)).slice(0, 160),
        // Keep the FULL description — truncating here destroyed what the user
        // typed (and dropped live descriptions entirely). The UI truncates for
        // display with a "..." expand button; storage never does.
        description: description || caption,
        content: caption || description,
        type: (type === 'text-story' ? 'story' : type === 'photo' ? 'photo' : type === 'video' ? 'video' : type) as any,
        creator: postData.user,
        creatorAvatar: (content.avatar as string) || '',
        views: '0',
        thumbnail: thumbCandidate || mediaStr,
        videoUrl: (content.videoUrl as string) || '',
        imageUrl: ((content.image as string) || mediaStr || thumbCandidate || '') as string,
        category: (content.category as string) || 'general',
        tags: (content.tags as string[]) || [],
        visibility: (postData as Record<string, unknown>).visibility as string,
        publishedAt: new Date().toISOString(),
      });
      if (indexError) {
        persistError = persistError || indexError;
        console.error('Failed to index content:', indexError);
      }
      // Also index the user profile for search discoverability
      const savedProfile = localStorage.getItem('userProfile');
      if (savedProfile) {
        const profile = JSON.parse(savedProfile);
        const cacheOwner = String(profile.id || profile._userEmail || '').trim().toLowerCase();
        const authorOwner = String(author.userId || '').trim().toLowerCase();
        const ownsCache = !cacheOwner || !authorOwner || cacheOwner === authorOwner;
        if (ownsCache && (profile.name || profile.username)) {
          const pid = profile.id || author.userId;
          await api.indexContent({
            id: 'profile-' + pid,
            title: profile.name || profile.username || postData.user,
            description: profile.bio || '',
            type: 'post',
            creator: profile.name || profile.username || postData.user,
            creatorAvatar: profile.avatar || '',
            views: '0',
            thumbnail: profile.avatar || '',
            category: 'profile',
            tags: ['profile', (profile.name || '').toLowerCase(), (profile.username || '').toLowerCase(), postData.user.toLowerCase()],
            publishedAt: new Date().toISOString(),
            content: profile.bio || '',
          });
        }
      }
    } catch (err) { console.error('Failed to index content:', err); }
    try {
      const savedProfile = localStorage.getItem('userProfile');
      const cached = savedProfile ? JSON.parse(savedProfile) : null;
      // Only ever write new posts into the signed-in author's own cached
      // profile. A cache left by a previous account on this device is ignored.
      const authorKeys = new Set(
        [author.userId].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean),
      );
      const cacheOwnerKeys = [
        cached?.id,
        cached?._userEmail,
        cached?.email,
      ].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
      const belongsToAuthor = !!cached && (
        cacheOwnerKeys.length === 0 || cacheOwnerKeys.some((k) => authorKeys.has(k))
      );
      const profile = belongsToAuthor
        ? cached
        : {
            _userEmail: author.userId,
            id: author.userId,
            name: author.username,
            username: author.username,
            avatar: author.avatar,
            bio: '',
            followers: 0,
            following: 0,
            posts: [],
          };
      // Preserve full-res image SEPARATELY from video so previews never crop
      // and a video URL is never rendered inside an <img>.
      const videoUrlStr = (content.videoUrl as string) || '';
      const mediaStr = typeof content.media === 'string' ? (content.media as string) : '';
      const imageStr = (content.image as string) || '';
      const thumbStr = (content.thumbnail as string) || '';
      const isVideo = content.mediaType === 'video' || type === 'video' || !!videoUrlStr;
      // For photos: image/media/thumbnail all carry the FULL image URL.
      // For videos: videoUrl/media carry the playable URL, thumbnail the poster.
      const fullImage = imageStr || (!isVideo ? (mediaStr || thumbStr) : '') || '';
      const fullThumb = thumbStr || fullImage || '';
      const fullMedia = isVideo ? (videoUrlStr || mediaStr) : (fullImage || mediaStr);
      const newHash = String((postData as any).contentHash || '');
      // Never store the same upload twice: same id, or the same exact file.
      profile.posts = (profile.posts || []).filter((p: any) =>
        String(p?.id) !== String(content.id) && !(newHash && String(p?.contentHash || '') === newHash),
      );
      profile.posts.unshift({
        id: content.id,
        user: postData.user,
        avatar: (content.avatar as string) || (postData.avatar as string) || '',
        time: 'just now',
        content: caption || description,
        // Keep the real description on the local row too, otherwise Profile
        // falls back to a truncated caption and fullscreen loses the text.
        title,
        description,
        image: fullImage || fullMedia,
        // Always a string in the local cache: a raw `media` array/object here
        // used to poison ProfilePage's <img src> after publishing a thought.
        media: fullMedia,
        thumbnail: fullThumb || (fullMedia as string),
        videoUrl: videoUrlStr,
        mediaType: (content.mediaType as string) || (isVideo ? 'video' : 'image'),
        duration: (content.duration as number) || 0,
        publicId: (content.publicId as string) || '',
        resourceType: (content.resourceType as string) || '',
        likes: 0,
        comments: 0,
        shares: 0,
        type,
        createdAt: new Date().toISOString(),
        contentHash: newHash || undefined,
      });
      localStorage.setItem('userProfile', JSON.stringify(profile));
    } catch (err) { console.error('Failed to update localStorage profile:', err); }
    // Invalidate search cache so new content appears immediately on EVERY
    // surface (ForYou, Following, Discover, Moments, Thoughts).
    broadcastPostCreated(postData, type);
    return persistError;
  }

  const handleFileUpload = async (files: FileList | File[] | null, type: string) => {
    if (!files || files.length === 0) return;

    // SAFETY PRE-SCREEN (before anything enters the editor): each picked file
    // runs through /api/content-screen. Flagged files never join the editor —
    // the user gets a clear warning modal naming what happened. Screening
    // problems fail open (publish-time moderation still quarantines).
    let safeFiles: File[] = Array.from(files);
    setSafetyChecking(true);
    setAppBusy(true);
    try {
      const results = await Promise.all(safeFiles.map(async (f) => {
        // Fingerprint the actual BYTES, never the caption/type/name. Two
        // different videos in the same category are fine; the exact same file
        // (copy/paste) is rejected for every user, including the original
        // uploader, until they delete their first copy.
        const [screen, fingerprint] = await Promise.all([
          screenMedia(f, { kind: type }),
          computeContentFingerprint(f),
        ]);
        let r = screen;
        if (r.verdict === 'allow') {
          const dup = await checkContentDuplicate(fingerprint);
          if (dup.duplicate) {
            r = {
              verdict: 'block',
              category: 'spam',
              checked: true,
              message: dup.owner === 'self'
                ? 'You already uploaded this exact file to Equyvo. Delete the original before posting it again.'
                : 'This exact file is already uploaded on Equyvo by another account. Duplicate files are not allowed.',
            };
          } else {
            // Carry this byte fingerprint through to the upload so the post
            // is published with the SAME hash the pre-check used.
            rememberFileFingerprint(f, fingerprint);
          }
        }
        return { f, r };
      }));
      const flagged = results.filter((x) => x.r.verdict !== 'allow');
      if (flagged.length > 0) {
        setSafetyWarn(flagged.map((x) => ({
          name: x.f.name || 'this file',
          category: x.r.category || 'unspecified',
          message: x.r.message,
        })));
      }
      safeFiles = results.filter((x) => x.r.verdict === 'allow').map((x) => x.f);
    } catch {
      safeFiles = Array.from(files);
    } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
      setSafetyChecking(false);
      setAppBusy(false);
    }
    if (safeFiles.length === 0) return;

    const file = safeFiles[0];

    switch (type) {
      case 'story':
        if (safeFiles.length > 0) {
          const validFiles = safeFiles.filter(file => {
            const isValidType = isImageFile(file) || isVideoFile(file);
            if (!isValidType) {
              showError('Please select only images or videos');
              return false;
            }
            const capError = checkPlanCap(file, 'Story');
            if (capError) {
              showError(capError);
              return false;
            }
            return true;
          });
          setStoryFiles(validFiles);
        }
        break;

      case 'thought':
        if (isVideoFile(file) || isImageFile(file)) {
          if (isVideoFile(file)) {
            // Check video duration (helper returns { valid, error }).
            const durationCheck = await validateVideoDuration(file, planCaps?.maxVideoSec || 0);
            const validDuration = typeof durationCheck === 'boolean' ? durationCheck : durationCheck.valid;
            const durationError = typeof durationCheck === 'object' ? durationCheck.error : undefined;
            if (!validDuration) {
              showError(durationError || 'Video must be less than 5 minutes long');
              return;
            }
            
            const capError = checkPlanCap(file, 'Thought video');
            if (capError) {
              showError(capError);
              return;
            }
            
            setThoughtVideo(file);
          } else {
            const capError = checkPlanCap(file, 'Thought image');
            if (capError) { showError(capError); return; }
            setThoughtVideo(file);
          }
        } else {
          showError('Please select a video, photo, or GIF');
        }
        break;


      case 'photo':
        if (isImageFile(file)) {
          const validPhotos = safeFiles.filter(file => {
            const isValidType = isImageFile(file);
            if (!isValidType) {
              showError('Please select only images');
              return false;
            }
            const capError = checkPlanCap(file, 'Photo');
            if (capError) {
              showError(capError);
              return false;
            }
            return true;
          });
          setPhotoFiles(validPhotos);
        } else {
          showError('Please select images only');
        }
        break;

      case 'video':
        if (isVideoFile(file)) {
          const validVideos = safeFiles.filter(file => {
            const isValidType = isVideoFile(file);
            if (!isValidType) {
              showError('Please select only videos');
              return false;
            }
            const capError = checkPlanCap(file, 'Video');
            if (capError) {
              showError(capError);
              return false;
            }
            return true;
          });
          setVideoFiles(validVideos);
        } else {
          showError('Please select videos only');
        }
        break;

      case 'moment':
        if (safeFiles.length > 0) {
          const validFiles = safeFiles.filter(file => {
            // Moments are the short-VIDEO surface. Photos belong in Photos —
            // accepting images here was how photos ended up in the video feed.
            const isValidType = isVideoFile(file);
            if (!isValidType) {
              showError('Moments are video-only. To share a photo, use the Photos tab.');
              return false;
            }
            const capError = checkPlanCap(file, 'Moment');
            if (capError) {
              showError(capError);
              return false;
            }
            return true;
          });
          setMomentFiles(validFiles);
        }
        break;
    }
  };

  const handleRemoveFile = (index: number, type: string) => {
    switch (type) {
      case 'story':
        // A cover cannot outlive its media: dropping the last file drops the cover too.
        setStoryFiles(prev => {
          const next = prev.filter((_, i) => i !== index);
          if (next.length === 0) clearStoryThumb();
          return next;
        });
        break;
      case 'thought':
        setThoughtVideo(null);
        clearThoughtThumb();
        break;

      case 'photo':
        setPhotoFiles(prev => prev.filter((_, i) => i !== index));
        break;

      case 'video':
        setVideoFiles(prev => {
          const next = prev.filter((_, i) => i !== index);
          if (next.length === 0) clearVideoThumb();
          return next;
        });
        break;

      case 'moment':
        setMomentFiles(prev => {
          const next = prev.filter((_, i) => i !== index);
          if (next.length === 0) clearMomentThumb();
          return next;
        });
        break;
    }
  };

  const handlePostStory = async (action: 'post' | 'schedule' | 'draft' = 'post') => {
    if (publishLockRef.current) {
      showError('A story publish is still running. One at a time, please.');
      return;
    }
    if (storyFiles.length === 0) {
      showError('Please select at least one file for your story');
      return;
    }
    publishLockRef.current = true;
      cancelUploadRequestedRef.current = false;
    try {
      const storyContent = {
        files: storyFiles,
        caption: (document.getElementById('story-caption') as HTMLTextAreaElement)?.value || ''
      };

      switch (action) {
      case 'post':
        setIsUploading(true);
        setUploadProgress({ phase: 'processing', pct: 1 });
        {
          // Sequential uploads: each file gets its own full progress window.
          const storyResults: Array<{ file: File; result: UploadResult | null }> = [];
          for (let i = 0; i < storyFiles.length; i++) {
            const file = storyFiles[i];
            const capErr = checkPlanCap(file, 'Story');
            if (capErr) { setUploadProgress(null); showError(capErr); continue; }
            const up = isImageFile(file) ? await compressImage(file) : file;
            const result = await runUpload(up, 'equyvo/stories', { index: i, count: storyFiles.length });
            if (cancelUploadRequestedRef.current) break;
            storyResults.push({ file, result });
          }
          if (cancelUploadRequestedRef.current) {
            setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
            setUploadProgress(null);
            uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
            return;
          }
          // Robust pairing: only media that actually uploaded gets persisted.
          // Failed files are left selected for retry and no orphan cover-only
          // story is ever created.
          const storySuccesses = storyResults.filter(
            (r): r is { file: File; result: UploadResult } => !!r.result,
          );
          if (storySuccesses.length === 0) {
            setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
            setUploadProgress(null);
            showError('Story upload failed — no cover was posted without its media.');
            break;
          }
          // The custom cover is uploaded only now that its media exists — and
          // it is a video-only concept: photo stories are their own preview
          // (a separate cover file demotes the original image on write).
          const hasVideoStory = storySuccesses.some(s => isVideoFile(s.file));
          const storyCustomThumb = hasVideoStory ? await uploadPendingThumb(storyThumbFile) : '';
          const newUploadedStories: UploadedStory[] = storySuccesses.map(({ file, result }, index) => ({
            id: Date.now().toString() + index,
            type: isImageFile(file) ? 'image' : 'video',
            fileName: file.name,
            fileSize: file.size,
            duration: isVideoFile(file) ? '0:15' : undefined,
            thumbnail: (isVideoFile(file) ? storyCustomThumb : '') || getThumbnailFromUpload(result),
            publicId: result?.publicId || '',
            resourceType: result?.resourceType || '',
            r2Key: result?.r2Key || '',
            uploadDate: new Date(),
            isPrivate: contentVisibility !== 'public',
            views: 0,
            likes: 0,
            comments: 0,
            shares: 0,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
          }));

          setUploadedStories(prev => [...prev, ...newUploadedStories]);
          setUploadProgress(null);
          let storyPersistError: string | null = null;
          for (let i = 0; i < newUploadedStories.length; i++) {
            const s = newUploadedStories[i];
            const secureUrl = storySuccesses[i]?.result?.secureUrl || '';
            if (!secureUrl) continue;
            const isVid = s.type === 'video';
            const err = await persistContent({
              id: s.id,
              type: 'story',
              content: (document.getElementById('story-caption') as HTMLTextAreaElement)?.value || '',
              image: isVid ? '' : secureUrl,
              media: secureUrl,
              thumbnail: s.thumbnail || secureUrl,
              videoUrl: isVid ? secureUrl : '',
              mediaType: isVid ? 'video' : 'image',
              publicId: s.publicId,
              resourceType: s.resourceType,
              r2Key: s.r2Key,
              user: getCurrentAuthor().username,
              avatar: getCurrentAuthor().avatar,
            });
            if (err) storyPersistError = err;
          }
          setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
          setUploadProgress(null);
          if (storyPersistError) {
            showError('Saved locally but feed sync failed: ' + storyPersistError);
          } else if (storySuccesses.length < storyResults.length) {
            deferredSuccess(`${storySuccesses.length} story item(s) posted; failed files were kept for retry.`);
          } else {
            deferredSuccess('Story posted successfully! It will be available for 24 hours.');
          }
          // Keep failed files selected for retry; the consumed cover is cleared.
          setStoryFiles(prev => prev.filter(f => !storySuccesses.some(s => s.file === f)));
          clearStoryThumb();

          window.dispatchEvent(new CustomEvent('storyUploaded', { detail: newUploadedStories }));
        }
        break;
      case 'schedule':
        if (!scheduleDateTime) {
          showError('Please select a date and time for scheduling');
          return;
        }
        {
          const newScheduledStory: ScheduledPost = {
            id: Date.now().toString(),
            type: 'story',
            content: storyContent,
            scheduledTime: new Date(scheduleDateTime),
            status: 'scheduled'
          };
          setScheduledPosts(prev => [...prev, newScheduledStory]);
        }
        deferredSuccess('Story scheduled successfully!');
        setStoryFiles([]);
        setShowScheduleModal(false);
        setScheduleDateTime('');
        break;
      case 'draft':
        {
          const newDraftStory: DraftPost = {
            id: Date.now().toString(),
            type: 'story',
            content: storyContent,
            createdAt: new Date()
          };
          setDraftPosts(prev => [...prev, newDraftStory]);
        }
        deferredSuccess('Story saved as draft!');
        break;
      }
    } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
      uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
      // post/schedule/draft paths that never touched progress also clear it here.
      if (action === 'post') setUploadProgress(null);
    }
  };

  const handlePostTextStory = async (action: 'post' | 'schedule' | 'draft' = 'post', forcedContent?: string, forcedChat?: boolean) => {
    if (publishLockRef.current) {
      showError('A story publish is still running. One at a time, please.');
      return;
    }
    // Poll mode: validate poll question + options instead of plain text.
    const isPoll = textStoryPollMode && !forcedContent;
    const storyContent = (forcedContent ?? (isPoll ? textStoryPollQuestion : textStoryContent)).trim();
    if (isPoll) {
      const opts = textStoryPollOptions.map((o) => o.trim()).filter(Boolean);
      if (!storyContent) { showError('Please enter a poll question'); return; }
      if (opts.length < 2) { showError('Please provide at least 2 poll options'); return; }
    } else if (!storyContent) {
      showError('Please enter some text for your story');
      return;
    }
    publishLockRef.current = true;
      cancelUploadRequestedRef.current = false;
    try {
    const textStoryData = {
      content: storyContent,
      background: textStoryBackground,
      color: textStoryColor
    };

    switch (action) {
      case 'post':
        setIsUploading(true);
        // Upload text story thumbnail (optional) before persisting.
        let textStoryThumbUrl = '';
        if (textStoryThumbFile) {
          try {
            const up = await runUpload(textStoryThumbFile, 'equyvo/stories/thumbnails', { index: 0, count: 1 });
            textStoryThumbUrl = up?.secureUrl || '';
          } catch { /* optional */ }
        }
        // Add text story to uploaded text stories list with analytics
        const newUploadedTextStory: UploadedTextStory = {
          id: Date.now().toString(),
          content: storyContent,
          backgroundColor: textStoryBackground,
          textColor: textStoryColor,
          thumbnail: textStoryThumbUrl,
          uploadDate: new Date(),
          isPrivate: contentVisibility !== 'public',
          views: 0,
          likes: 0,
          comments: 0,
          shares: 0,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 hours from now
            chatWithAudience: (forcedChat === true) ? true : textStoryChatWithAudience,
            chatPrompt: (forcedChat === true || textStoryChatWithAudience) ? ((textStoryChatPrompt || forcedContent || 'Chat with your creator').trim() || 'Chat with your creator') : undefined,
            isPoll,
            pollOptions: isPoll ? textStoryPollOptions.map((o) => o.trim()).filter(Boolean) : undefined,
            boxColor: textStoryBoxColor,
        };

        setUploadedTextStories(prev => [...prev, newUploadedTextStory]);
        const textStoryErr = await persistContent({ id: newUploadedTextStory.id, type: 'text-story', content: newUploadedTextStory.content, thumbnail: textStoryThumbUrl, image: textStoryThumbUrl, background: newUploadedTextStory.backgroundColor, color: newUploadedTextStory.textColor, backgroundColor: newUploadedTextStory.backgroundColor, textColor: newUploadedTextStory.textColor, chatWithAudience: newUploadedTextStory.chatWithAudience, chatPrompt: newUploadedTextStory.chatPrompt, isPoll: newUploadedTextStory.isPoll, pollOptions: newUploadedTextStory.pollOptions, boxColor: newUploadedTextStory.boxColor });
        setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
        setUploadProgress(null);
        if (textStoryErr) {
          showError('Saved locally but feed sync failed: ' + textStoryErr);
        } else {
          deferredSuccess('Text story posted successfully! It will be available for 24 hours.');
        }
        setTextStoryContent('');
        setTextStoryBackground('#000000');
        setTextStoryColor('#FFFFFF');
        setTextStoryChatWithAudience(false);
        setTextStoryChatPrompt('Chat with your creator');
        setTextStoryPollMode(false);
        setTextStoryPollQuestion('');
        setTextStoryPollOptions(['', '']);
        setTextStoryBoxColor('auto');
        setTextStoryThumbFile(null);
        setTextStoryThumbPreview('');
        
        // Emit event to notify HomePage that user has uploaded stories
        window.dispatchEvent(new CustomEvent('storyUploaded', { detail: [newUploadedTextStory] }));
        break;
      case 'schedule':
        if (!scheduleDateTime) {
          showError('Please select a date and time for scheduling');
          return;
        }
        const newScheduledTextStory: ScheduledPost = {
          id: Date.now().toString(),
          type: 'text-story',
          content: textStoryData,
          scheduledTime: new Date(scheduleDateTime),
          status: 'scheduled'
        };
        setScheduledPosts(prev => [...prev, newScheduledTextStory]);
        deferredSuccess('Text story scheduled successfully!');
        setTextStoryContent('');
        setTextStoryBackground('#000000');
        setTextStoryColor('#FFFFFF');
        setTextStoryChatWithAudience(false);
        setTextStoryChatPrompt('Chat with your creator');
        setShowScheduleModal(false);
        setScheduleDateTime('');
        break;
      case 'draft':
        const newDraftTextStory: DraftPost = {
          id: Date.now().toString(),
          type: 'text-story',
          content: textStoryData,
          createdAt: new Date()
        };
        setDraftPosts(prev => [...prev, newDraftTextStory]);
        deferredSuccess('Text story saved as draft!');
        setTextStoryChatWithAudience(false);
        setTextStoryChatPrompt('Chat with your creator');
        break;
    }
    } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
      uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
    }
  };

  const handlePostThought = async (action: 'post' | 'schedule' | 'draft' = 'post') => {
    if (publishLockRef.current) {
      showError('A thought publish is still running. One at a time, please.');
      return;
    }
    if (!thoughtContent.trim()) {
      showError('Please enter your thought');
      return;
    }
    publishLockRef.current = true;
      cancelUploadRequestedRef.current = false;
    try {
    const thoughtData = {
      content: thoughtContent,
      video: thoughtVideo
    };

    switch (action) {
      case 'post':
        setIsUploading(true);
        let thoughtUploadResult: { secureUrl: string; resourceType: string; publicId?: string; r2Key?: string; variants?: { thumbnail?: string } | null } | null = null;
        if (thoughtVideo) {
          const capErr = checkPlanCap(thoughtVideo, 'Thought media');
          if (capErr) { setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {}; setUploadProgress(null); showError(capErr); break; }
          try {
            const uploadFile = thoughtVideo.type.startsWith('image/') ? await compressImage(thoughtVideo) : thoughtVideo;
            const upResult = await runUpload(uploadFile, 'equyvo/thoughts', { index: 0, count: 1 });
            if (cancelUploadRequestedRef.current) { setUploadProgress(null); return; }
            if (upResult) {
              thoughtUploadResult = { secureUrl: upResult.secureUrl, resourceType: upResult.resourceType, publicId: upResult.publicId || undefined, r2Key: upResult.r2Key || undefined, variants: upResult.variants };
            }
          } catch (err) {
            setUploadProgress(null);
            showError('Upload failed for thought media');
          }
        }

        let thoughtThumbnail = getThumbnailFromUpload(thoughtUploadResult);
        // The thumbnail is uploaded only when there is real thought media:
        // a cover can never be posted without its photo/video.
        const thoughtMediaType = isImageFile(thoughtVideo) ? 'image' : isVideoFile(thoughtVideo) ? 'video' : undefined;
        const thoughtSecureUrl = thoughtUploadResult?.secureUrl || '';
        if (thoughtVideo && !thoughtSecureUrl) {
          setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
          setUploadProgress(null);
          showError('Thought media upload failed — nothing was posted without its media.');
          break;
        }
        // A custom cover is a video-only concept: a photo IS its own preview,
        // and uploading a separate thumb file demotes the original image on
        // write (the original used to vanish while the cover survived).
        const thoughtCustomThumb = await uploadPendingThumb(isVideoFile(thoughtVideo) ? thoughtThumbFile : null);
        if (thoughtCustomThumb) thoughtThumbnail = thoughtCustomThumb;
        // Videos without a server poster get one captured client-side so the
        // Thoughts feed still shows a preview (never a blank card).
        if (isVideoFile(thoughtVideo) && !thoughtThumbnail) {
          try {
            const poster = await captureVideoPoster(thoughtVideo);
            if (poster) thoughtThumbnail = poster;
          } catch { /* poster is best-effort */ }
        }
        const newUploadedThought: UploadedThought = {
          id: Date.now().toString(),
          content: thoughtContent,
          hasMedia: !!thoughtVideo,
          mediaType: thoughtMediaType,
          mediaUrl: thoughtSecureUrl || (thoughtVideo ? '' : undefined),
          thumbnail: thoughtThumbnail || thoughtSecureUrl || undefined,
          publicId: thoughtUploadResult?.publicId || '',
          resourceType: thoughtUploadResult?.resourceType || '',
          r2Key: thoughtUploadResult?.r2Key || '',
          uploadDate: new Date(),
          isPrivate: contentVisibility !== 'public',
          views: 0,
          likes: 0,
          comments: 0,
          shares: 0,
          reacts: 0
        };

        setUploadedThoughts(prev => [...prev, newUploadedThought]);
        // Preserve the playable URL + ThoughtsPage media array. Without this
        // the thought text saved but its photo/video never rendered.
        const thoughtMediaArray = thoughtSecureUrl && thoughtMediaType
          ? [{ type: thoughtMediaType === 'video' ? 'video' : inferMimeType(thoughtVideo) === 'image/gif' ? 'gif' : 'photo', url: thoughtSecureUrl, thumbnail: thoughtThumbnail || thoughtSecureUrl }]
          : undefined;
        const persistErr = await persistContent({
          id: newUploadedThought.id,
          type: 'thought',
          content: newUploadedThought.content,
          image: thoughtMediaType === 'video' ? '' : (thoughtSecureUrl || thoughtThumbnail),
          thumbnail: thoughtThumbnail || thoughtSecureUrl,
          media: thoughtMediaArray ?? thoughtSecureUrl,
          mediaUrl: thoughtSecureUrl || undefined,
          videoUrl: thoughtMediaType === 'video' ? thoughtSecureUrl : '',
          mediaType: thoughtMediaType,
          image_url: thoughtMediaType === 'video' ? '' : (thoughtSecureUrl || thoughtThumbnail),
          publicId: newUploadedThought.publicId,
          resourceType: newUploadedThought.resourceType,
          r2Key: newUploadedThought.r2Key,
        });
        setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
        setUploadProgress(null);
        if (persistErr) {
          showError('Thought saved locally but feed sync failed: ' + persistErr);
        } else {
          deferredSuccess('Thought posted successfully!');
        }
        setThoughtContent('');
        setThoughtVideo(null);
        clearThoughtThumb();
        break;
      case 'schedule':
        if (!scheduleDateTime) {
          showError('Please select a date and time for scheduling');
          return;
        }
        const newScheduledThought: ScheduledPost = {
          id: Date.now().toString(),
          type: 'thought',
          content: thoughtData,
          scheduledTime: new Date(scheduleDateTime),
          status: 'scheduled'
        };
        setScheduledPosts(prev => [...prev, newScheduledThought]);
        deferredSuccess('Thought scheduled successfully!');
        setThoughtContent('');
        setThoughtVideo(null);
        setShowScheduleModal(false);
        setScheduleDateTime('');
        break;
      case 'draft':
        const newDraftThought: DraftPost = {
          id: Date.now().toString(),
          type: 'thought',
          content: thoughtData,
          createdAt: new Date()
        };
        setDraftPosts(prev => [...prev, newDraftThought]);
        deferredSuccess('Thought saved as draft!');
        break;
    }
    } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
      uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
    }
  };

  const handlePostPhotos = async (action: 'post' | 'schedule' | 'draft' = 'post') => {
    if (publishLockRef.current) {
      showError('A photo publish is still running. One at a time, please.');
      return;
    }
    if (photoFiles.length === 0) {
      showError('Please select at least one photo');
      return;
    }
    if (externalAudio && !isReusableAudio(externalAudio)) {
      showError('That audio is original audio and cannot be used in a post.');
      return;
    }
    publishLockRef.current = true;
      cancelUploadRequestedRef.current = false;
    try {
      const photosData = {
        files: photoFiles,
        caption: photoCaption,
        externalAudio: externalAudioAllowed('photo') && isReusableAudio(externalAudio) ? externalAudio : null,
      };

      switch (action) {
      case 'post':
        setIsUploading(true);
        setUploadProgress({ phase: 'processing', pct: 1 });
        {
          const uploadedPhotoResults: Array<{ file: File; result: UploadResult | null }> = [];
          for (let i = 0; i < photoFiles.length; i++) {
            const file = photoFiles[i];
            const capErr = checkPlanCap(file, 'Photo');
            if (capErr) { setUploadProgress(null); showError(capErr); continue; }
            const up = isImageFile(file) ? await compressImage(file) : file;
            const result = await runUpload(up, 'equyvo/photos', { index: i, count: photoFiles.length });
            if (cancelUploadRequestedRef.current) break;
            uploadedPhotoResults.push({ file, result });
          }
          if (cancelUploadRequestedRef.current) {
            setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
            setUploadProgress(null);
            uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
            return;
          }

          // Only photos that actually uploaded are persisted — failed files stay
          // selected for retry and no media-less item is ever created.
          const photoSuccesses = uploadedPhotoResults.filter(
            (r): r is { file: File; result: UploadResult } => !!r.result,
          );
          if (photoSuccesses.length === 0) {
            setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
            setUploadProgress(null);
            showError('Photo upload failed — nothing was posted without its media.');
            break;
          }
          const newUploadedPhotos: UploadedPhoto[] = photoSuccesses.map(({ file, result }, index) => ({
            id: Date.now().toString() + index,
            fileName: file.name,
            fileSize: file.size,
            thumbnail: getThumbnailFromUpload(result) || (result?.secureUrl && isImageFile(file) ? result.secureUrl : ''),
            caption: photoCaption,
            mediaType: isVideoFile(file) ? 'video' : 'image',
            videoUrl: isVideoFile(file) ? result?.secureUrl || '' : '',
            duration: result?.duration,
            publicId: result?.publicId || '',
            resourceType: result?.resourceType || '',
            r2Key: result?.r2Key || '',
            uploadDate: new Date(),
            isPrivate: contentVisibility !== 'public',
            views: 0,
            likes: 0,
            comments: 0,
            shares: 0
          }));

          setUploadedPhotos(prev => [...prev, ...newUploadedPhotos]);
          setUploadProgress(null);
          let photoPersistError: string | null = null;
          for (let i = 0; i < newUploadedPhotos.length; i++) {
            const p = newUploadedPhotos[i];
            // Full-res URL straight from the upload result — never the cropped thumbnail.
            const secureUrl = photoSuccesses[i]?.result?.secureUrl || '';
            if (!secureUrl) continue;
            const err = await persistContent({
              id: p.id,
              type: p.mediaType === 'video' ? 'video' : 'photo',
              content: p.caption,
              title: p.caption || '',
              description: p.caption || '',
              image: p.mediaType === 'video' ? '' : secureUrl,
              media: secureUrl,
              thumbnail: p.thumbnail || secureUrl,
              videoUrl: p.videoUrl,
              mediaType: p.mediaType,
              duration: p.duration,
              publicId: p.publicId,
              resourceType: p.resourceType,
              r2Key: p.r2Key,
              song: externalAudioAllowed('photo') && isReusableAudio(externalAudio) ? externalAudio?.name || 'original sound' : 'original sound',
              externalAudio: externalAudioAllowed('photo') && isReusableAudio(externalAudio) ? externalAudio || undefined : undefined,
            });
            if (err) photoPersistError = err;
          }
          setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
          setUploadProgress(null);
          if (photoPersistError) {
            showError('Saved locally but feed sync failed: ' + photoPersistError);
          } else if (photoSuccesses.length < uploadedPhotoResults.length) {
            deferredSuccess(`${photoSuccesses.length} photo(s) posted; failed files were kept for retry.`);
          } else {
            deferredSuccess(`${photoSuccesses.length} photo(s) posted successfully!`);
          }
          // Keep failed files selected for retry.
          setPhotoFiles(prev => prev.filter(f => !photoSuccesses.some(s => s.file === f)));
          setPhotoCaption('');
        }
        break;
      case 'schedule':
        if (!scheduleDateTime) {
          showError('Please select a date and time for scheduling');
          return;
        }
        {
          const newScheduledPhotos: ScheduledPost = {
            id: Date.now().toString(),
            type: 'photos',
            content: photosData,
            scheduledTime: new Date(scheduleDateTime),
            status: 'scheduled'
          };
          setScheduledPosts(prev => [...prev, newScheduledPhotos]);
        }
        deferredSuccess(`${photoFiles.length} photo(s) scheduled successfully!`);
        setPhotoFiles([]);
        setPhotoCaption('');
        setShowScheduleModal(false);
        setScheduleDateTime('');
        break;
      case 'draft':
        {
          const newDraftPhotos: DraftPost = {
            id: Date.now().toString(),
            type: 'photos',
            content: photosData,
            createdAt: new Date()
          };
          setDraftPosts(prev => [...prev, newDraftPhotos]);
        }
        deferredSuccess(`${photoFiles.length} photo(s) saved as draft!`);
        break;
      }
    } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
      uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
      if (action === 'post') setUploadProgress(null);
    }
  };

  const handlePostVideos = async (action: 'post' | 'schedule' | 'draft' = 'post') => {
    if (publishLockRef.current) {
      showError('A video publish is still running. One at a time, please.');
      return;
    }
    if (videoFiles.length === 0) {
      showError('Please select at least one video');
      return;
    }
    publishLockRef.current = true;
      cancelUploadRequestedRef.current = false;
    try {
      const videosData = {
        files: videoFiles,
        caption: videoCaption
      };

      switch (action) {
      case 'post':
        setIsUploading(true);
        setUploadProgress({ phase: 'processing', pct: 1 });
        {
          const uploadedVideoResults: Array<{ file: File; result: UploadResult | null; durationSec?: number }> = [];
          for (let i = 0; i < videoFiles.length; i++) {
            const file = videoFiles[i];
            const capErr = checkPlanCap(file, 'Video');
            if (capErr) { setUploadProgress(null); showError(capErr); continue; }
            // Length pre-check (plan seconds): stop BEFORE a multi-GB upload
            // so rejection never arrives after minutes of transferring.
            const durationSec = await probeVideoDuration(file);
            const maxSec = planCaps?.maxVideoSec || 0;
            if (durationSec && maxSec && durationSec > maxSec) {
              setUploadProgress(null);
              showError(IS_AMAZON_BUILD
                ? `Video is ${Math.floor(durationSec / 60)}m ${durationSec % 60}s — the maximum is ${Math.floor(maxSec / 60)} minutes.`
                : `Video is ${Math.floor(durationSec / 60)}m ${durationSec % 60}s — the ${planCaps!.planLabel} plan allows up to ${Math.floor(maxSec / 60)} minutes of video. Upgrade for longer uploads.`);
              continue;
            }
            const result = await runUpload(file, 'equyvo/videos', { index: i, count: videoFiles.length });
            if (cancelUploadRequestedRef.current) break;
            uploadedVideoResults.push({ file, result, durationSec });
          }
          if (cancelUploadRequestedRef.current) {
            setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
            setUploadProgress(null);
            uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
            return;
          }

          // Only videos that actually uploaded are persisted — failed files are
          // kept selected for retry and no thumbnail-only item is ever created.
          const videoSuccesses = uploadedVideoResults.filter(
            (r): r is { file: File; result: UploadResult; durationSec?: number } => !!r.result,
          );
          if (videoSuccesses.length === 0) {
            setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
            setUploadProgress(null);
            showError('Video upload failed — no thumbnail was posted without its video.');
            break;
          }
          // Custom thumbnail from the separate section wins (uploaded only now
          // that its video media exists).
          const videoCustomThumb = await uploadPendingThumb(videoThumbFile);

          // Client posters for videos that arrived without a thumbnail.
          const videoPosters = await Promise.all(
            videoSuccesses.map(async ({ file, result }) => {
              const t = getThumbnailFromUpload(result);
              if (t) return t;
              try {
                const poster = await captureVideoPoster(file);
                return poster || '';
              } catch { return ''; }
            })
          );
          const newUploadedVideos: UploadedVideo[] = videoSuccesses.map(({ file, result, durationSec }, index) => ({
            id: Date.now().toString() + index,
            title: videoCaption || file.name,
            fileName: file.name,
            fileSize: file.size,
            duration: result?.duration
              ? `${Math.floor(result.duration / 60)}:${String(Math.floor(result.duration % 60)).padStart(2, '0')}`
              : durationSec
                ? `${Math.floor(durationSec / 60)}:${String(durationSec % 60).padStart(2, '0')}`
                : '0:00',
            thumbnail: videoCustomThumb || videoPosters[index] || getThumbnailFromUpload(result),
            videoUrl: result?.secureUrl || '',
            publicId: result?.publicId || '',
            resourceType: result?.resourceType || '',
            r2Key: result?.r2Key || '',
            uploadDate: new Date(),
            isPrivate: contentVisibility !== 'public',
            views: 0,
            likes: 0,
            comments: 0,
            shares: 0,
            watchTime: 0,
            engagement: 0
          }));

          setUploadedVideos(prev => [...prev, ...newUploadedVideos]);
          setUploadProgress(null);
          let videoPersistError: string | null = null;
          for (let i = 0; i < newUploadedVideos.length; i++) {
            const v = newUploadedVideos[i];
            if (!v.videoUrl) continue;
            const err = await persistContent({
              id: v.id, type: 'video', content: v.title, title: v.title, description: v.title, image: '', media: v.videoUrl, thumbnail: v.thumbnail, videoUrl: v.videoUrl, mediaType: 'video', duration: videoSuccesses[i]?.durationSec, publicId: v.publicId, resourceType: v.resourceType, r2Key: v.r2Key,
            });
            if (err) videoPersistError = err;
          }
          setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
          setUploadProgress(null);
          if (videoPersistError) {
            showError('Saved locally but feed sync failed: ' + videoPersistError);
          } else if (videoSuccesses.length < uploadedVideoResults.length) {
            deferredSuccess(`${videoSuccesses.length} video(s) posted; failed files were kept for retry.`);
          } else {
            deferredSuccess(`${videoSuccesses.length} video(s) posted successfully!`);
          }
          // Keep failed files selected for retry; the consumed thumbnail is cleared.
          setVideoFiles(prev => prev.filter(f => !videoSuccesses.some(s => s.file === f)));
          setVideoCaption('');
          clearVideoThumb();
        }
        break;
      case 'schedule':
        if (!scheduleDateTime) {
          showError('Please select a date and time for scheduling');
          return;
        }
        {
          const newScheduledVideos: ScheduledPost = {
            id: Date.now().toString(),
            type: 'videos',
            content: videosData,
            scheduledTime: new Date(scheduleDateTime),
            status: 'scheduled'
          };
          setScheduledPosts(prev => [...prev, newScheduledVideos]);
        }
        deferredSuccess(`${videoFiles.length} video(s) scheduled successfully!`);
        setVideoFiles([]);
        setVideoCaption('');
        setShowScheduleModal(false);
        setScheduleDateTime('');
        break;
      case 'draft':
        {
          const newDraftVideos: DraftPost = {
            id: Date.now().toString(),
            type: 'videos',
            content: videosData,
            createdAt: new Date()
          };
          setDraftPosts(prev => [...prev, newDraftVideos]);
        }
        deferredSuccess(`${videoFiles.length} video(s) saved as draft!`);
        break;
      }
    } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
      uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
      if (action === 'post') setUploadProgress(null);
    }
  };

  const handlePostLive = async (action: 'post' | 'schedule' | 'draft' = 'post') => {
    switch (action) {
      case 'post':
        if (publishLockRef.current) {
          showError('A publish is still running. One at a time, please.');
          return;
        }
        if (!liveTitle.trim()) {
          showError('Please enter a title for your live stream');
          return;
        }
        // Ask the broadcaster how to capture BEFORE anything is started:
        // camera & microphone, or a screen/app window via the system picker.
        setLiveStudioStage('choose');
        setLiveSourceDialogOpen(true);
        break;
      case 'schedule':
        if (publishLockRef.current) {
          showError('A publish is still running. One at a time, please.');
          return;
        }
        if (!scheduleDateTime) {
          showError('Please select a date and time for scheduling');
          return;
        }
        publishLockRef.current = true;
      cancelUploadRequestedRef.current = false;
        try {
          const newScheduledLive: ScheduledPost = {
            id: Date.now().toString(),
            type: 'live',
            content: { title: liveTitle, description: liveDescription },
            scheduledTime: new Date(scheduleDateTime),
            status: 'scheduled'
          };
          setScheduledPosts(prev => [...prev, newScheduledLive]);
          deferredSuccess('Live stream scheduled successfully!');
          setLiveTitle('');
          setLiveDescription('');
          setShowScheduleModal(false);
          setScheduleDateTime('');
        } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
          uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
        }
        break;
      case 'draft':
        if (publishLockRef.current) {
          showError('A publish is still running. One at a time, please.');
          return;
        }
        publishLockRef.current = true;
      cancelUploadRequestedRef.current = false;
        try {
          const newDraftLive: DraftPost = {
            id: Date.now().toString(),
            type: 'live',
            content: { title: liveTitle, description: liveDescription },
            createdAt: new Date()
          };
          setDraftPosts(prev => [...prev, newDraftLive]);
          deferredSuccess('Live stream saved as draft!');
        } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
          uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
        }
        break;
    }
  };

  const handlePostMoment = async (action: 'post' | 'schedule' | 'draft' = 'post') => {
    if (publishLockRef.current) {
      showError('A moment publish is still running. One at a time, please.');
      return;
    }
    if (momentFiles.length === 0) {
      showError('Please select at least one photo or video');
      return;
    }
    if (externalAudio && !isReusableAudio(externalAudio)) {
      showError('That audio is original audio and cannot be used in a Moment.');
      return;
    }
    publishLockRef.current = true;
      cancelUploadRequestedRef.current = false;
    try {
      const momentsData = {
        files: momentFiles,
        content: momentContent,
        externalAudio: externalAudioAllowed('moment') && isReusableAudio(externalAudio) ? externalAudio : null,
      };

      switch (action) {
      case 'post':
        setIsUploading(true);
        setUploadProgress({ phase: 'processing', pct: 1 });
        {
          const uploadedResults: Array<{ file: File; result: UploadResult | null; durationSec?: number }> = [];
          for (let i = 0; i < momentFiles.length; i++) {
            const file = momentFiles[i];
            const capErr = checkPlanCap(file, 'Moment');
            if (capErr) { setUploadProgress(null); showError(capErr); continue; }
            const durationSec = isVideoFile(file) ? await probeVideoDuration(file) : undefined;
            const maxSec = planCaps?.maxVideoSec || 0;
            if (durationSec && maxSec && durationSec > maxSec) {
              setUploadProgress(null);
              showError(IS_AMAZON_BUILD
                ? `Moment video is ${Math.floor(durationSec / 60)} minutes long — the maximum is ${Math.floor(maxSec / 60)} minutes.`
                : `Moment video is ${Math.floor(durationSec / 60)} minutes long — the ${planCaps!.planLabel} plan allows up to ${Math.floor(maxSec / 60)} minutes. Upgrade for longer uploads.`);
              continue;
            }
            const up = isImageFile(file) ? await compressImage(file) : file;
            const result = await runUpload(up, 'equyvo/moments', { index: i, count: momentFiles.length });
            if (cancelUploadRequestedRef.current) break;
            uploadedResults.push({ file, result, durationSec });
          }
          if (cancelUploadRequestedRef.current) {
            setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
            setUploadProgress(null);
            uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
            return;
          }

          // Only moment media that actually uploaded is persisted — failed files
          // stay selected for retry and no cover-only item is ever created.
          const momentSuccesses = uploadedResults.filter(
            (r): r is { file: File; result: UploadResult; durationSec?: number } => !!r.result,
          );
          if (momentSuccesses.length === 0) {
            setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
            setUploadProgress(null);
            showError('Moment upload failed — no cover was posted without its media.');
            break;
          }
          // Custom cover from the separate thumbnail section wins for VIDEO
          // moments only (uploaded only now that its media exists). Photos are
          // their own preview — a separate cover file demotes the original
          // image on write.
          const hasVideoMoment = momentSuccesses.some(s => isVideoFile(s.file));
          const momentCustomThumb = hasVideoMoment ? await uploadPendingThumb(momentThumbFile) : '';

          // Posters for video moments + full URLs for photo moments.
          const momentPosters = await Promise.all(
            momentSuccesses.map(async ({ file, result }) => {
              const t = getThumbnailFromUpload(result);
              if (t) return t;
              if (isVideoFile(file)) {
                try {
                  const poster = await captureVideoPoster(file);
                  return poster || '';
                } catch { return ''; }
              }
              return result?.secureUrl || '';
            })
          );
          const newUploadedMoments: UploadedMoment[] = momentSuccesses.map(({ file, result }, index) => ({
            id: Date.now().toString() + index,
            fileName: file.name,
            fileSize: file.size,
            thumbnail: (isVideoFile(file) ? momentCustomThumb : '') || momentPosters[index] || getThumbnailFromUpload(result) || (result?.secureUrl && isImageFile(file) ? result.secureUrl : ''),
            mediaType: isImageFile(file) ? 'image' : 'video',
            videoUrl: isVideoFile(file) ? result?.secureUrl || '' : '',
            publicId: result?.publicId || '',
            resourceType: result?.resourceType || '',
            r2Key: result?.r2Key || '',
            content: momentContent,
            uploadDate: new Date(),
            isPrivate: contentVisibility !== 'public',
            views: 0,
            likes: 0,
            comments: 0,
          }));

          setUploadedMoments(prev => [...prev, ...newUploadedMoments]);
          setUploadProgress(null);
          let momentPersistError: string | null = null;
          for (let i = 0; i < newUploadedMoments.length; i++) {
            const m = newUploadedMoments[i];
            const secureUrl = momentSuccesses[i]?.result?.secureUrl || '';
            if (!secureUrl) continue;
            // Photo moment: media/image/thumbnail = full image. Video moment:
            // media/videoUrl = playable URL, thumbnail = poster only.
            const err = await persistContent({
              id: m.id,
              type: 'moment',
              content: m.content,
              image: m.mediaType === 'video' ? '' : (secureUrl || m.thumbnail),
              media: m.mediaType === 'video' ? (m.videoUrl || secureUrl) : (secureUrl || m.thumbnail),
              thumbnail: m.thumbnail || secureUrl,
              mediaType: m.mediaType,
              videoUrl: m.videoUrl,
              duration: momentSuccesses[i]?.durationSec,
              publicId: m.publicId,
              resourceType: m.resourceType,
              r2Key: m.r2Key,
              song: externalAudioAllowed('moment') && isReusableAudio(externalAudio) ? externalAudio?.name || 'original sound' : 'original sound',
              externalAudio: externalAudioAllowed('moment') && isReusableAudio(externalAudio) ? externalAudio || undefined : undefined,
            });
            if (err) momentPersistError = err;
          }
          setIsUploading(false); try { setUploadState({ isUploading: false, progress: null }); } catch {};
          setUploadProgress(null);
          if (momentPersistError) {
            showError('Saved locally but feed sync failed: ' + momentPersistError);
          } else if (momentSuccesses.length < uploadedResults.length) {
            deferredSuccess(`${momentSuccesses.length} moment(s) posted; failed files were kept for retry.`);
          } else {
            deferredSuccess(`${momentSuccesses.length} moment(s) posted successfully!`);
          }
          // Keep failed files selected for retry; the consumed cover is cleared.
          setMomentFiles(prev => prev.filter(f => !momentSuccesses.some(s => s.file === f)));
          setMomentContent('');
          clearMomentThumb();
        }
        break;
      case 'schedule':
        if (!scheduleDateTime) {
          showError('Please select a date and time for scheduling');
          return;
        }
        {
          const newScheduledMoments: ScheduledPost = {
            id: Date.now().toString(),
            type: 'moments',
            content: momentsData,
            scheduledTime: new Date(scheduleDateTime),
            status: 'scheduled'
          };
          setScheduledPosts(prev => [...prev, newScheduledMoments]);
        }
        deferredSuccess(`${momentFiles.length} moment(s) scheduled successfully!`);
        setMomentFiles([]);
        setMomentContent('');
        setShowScheduleModal(false);
        setScheduleDateTime('');
        break;
      case 'draft':
        {
          const newDraftMoments: DraftPost = {
            id: Date.now().toString(),
            type: 'moments',
            content: momentsData,
            createdAt: new Date()
          };
          setDraftPosts(prev => [...prev, newDraftMoments]);
        }
        deferredSuccess(`${momentFiles.length} moment(s) saved as draft!`);
        break;
      }
    } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
      uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
      if (action === 'post') setUploadProgress(null);
    }
  };

  // Stop every local capture resource (used both on "End live" and on a
  // failed start, so a denied/failed attempt never leaves camera or mic on).
  const stopLiveCapture = () => {
    try {
      if (liveRecorderRef.current && liveRecorderRef.current.state !== 'inactive') {
        liveRecorderRef.current.stop();
      }
    } catch { /* ignore */ }
    try { liveStreamRef.current?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    liveStreamRef.current = null;
    liveRecorderRef.current = null;
    try { if (liveChunkTimerRef.current) clearInterval(liveChunkTimerRef.current); } catch { /* ignore */ }
    liveChunkTimerRef.current = null;
    try { liveRelayRef.current?.close(); } catch { /* ignore */ }
    liveRelayRef.current = null;
    releaseScreenPip();
    try { liveRawScreenRef.current?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    liveRawScreenRef.current = null;
    releaseExtraCamera();
    stopFloatingOverlay();
    releaseLiveCameras();
  };

  // Progressive ("simultaneous") upload while the session is live. Every
  // segment is uploaded and registered with /api/live/chunk, where the server
  // re-checks authentication, session ownership, title moderation and storage
  // caps. A transient failure is logged; the next tick retries the same data.
  const uploadLiveChunk = async (contentIdOverride?: string) => {
    const contentId = contentIdOverride || liveContentIdRef.current;
    if (!contentId || liveChunkUploadingRef.current) return;
    const pending = liveChunkChunksRef.current;
    if (!pending.length) return;
    liveChunkUploadingRef.current = true;
    try {
      const mime = (recorderMimeRef.current || pickRecorderMime() || 'video/webm').split(';')[0];
      const blob = new Blob(pending.slice(), { type: mime });
      if (!blob.size) return;
      const sequence = liveChunkSeqRef.current;
      const file = new File([blob], `live-${contentId}-part-${sequence}.${extForMime(mime)}`, { type: mime });
      const { data, error } = await api.uploadFile(
        file,
        `equyvo/live/${contentId}/chunks`,
        undefined,
        { duration: Math.max(1, Math.round((Date.now() - (recordingStartRef.current || Date.now())) / 1000)) },
      );
      if (error || !data?.secureUrl) {
        console.warn('Live chunk upload failed:', error || 'no URL returned');
        return;
      }
      const { error: chunkErr } = await api.liveChunk({
        contentId,
        source: liveSourceRef.current,
        sequence,
        url: data.secureUrl,
        bytes: file.size,
        mime,
      });
      if (chunkErr) {
        console.warn('Live chunk rejected by server:', chunkErr);
        return;
      }
      liveChunkSeqRef.current += 1;
      setLiveChunksSaved(liveChunkSeqRef.current);
      // Accepted chunks are persisted server-side; drop the local snapshot.
      liveChunkChunksRef.current = [];
    } catch (e) {
      console.warn('Live chunk uploader error:', e);
    } finally {
      liveChunkUploadingRef.current = false;
    }
  };

  // Everything that makes a broadcast genuinely live on the server. Shared by
  // the web MediaRecorder path and the native MediaProjection/ReplayKit path.
  const commitLiveStart = async (
    sourceValue: 'camera' | 'screen',
    thumb: { url: string; publicId: string; resourceType: string; r2Key: string },
    relayAvailable = true,
  ) => {
    const author = getCurrentAuthor();
    const liveId = Date.now().toString();
    const liveContent = {
      id: liveId,
      type: 'live',
      contentType: 'live',
      title: liveTitle,
      description: liveDescription,
      thumbnail: thumb.url,
      publicId: thumb.publicId,
      resourceType: thumb.resourceType,
      r2Key: thumb.r2Key,
      source: sourceValue,
      relay: relayAvailable,
      user: author.username,
      userId: author.userId,
      avatar: author.avatar,
      creator: author.username,
      isLive: true,
      live: true,
      time: 'just now',
      createdAt: new Date().toISOString(),
      views: 0,
      likes: 0,
      comments: 0,
    };

    // STRICT: both the content row AND the backend session must be accepted.
    // They share the locally-generated liveId, so run them in parallel — two
    // serial network round-trips were the main "Go Live" startup delay.
    const [liveErr, presence] = await Promise.all([
      persistContent(liveContent),
      api.liveStart({
        contentId: liveId,
        title: liveTitle || 'Live now',
        description: liveDescription || '',
        thumbnail: thumb.url || '',
        source: sourceValue,
        relay: relayAvailable,
      }),
    ]);
    liveRollbackContentRef.current = liveId;
    if (liveErr || presence.error) {
      // Either half failing must roll back BOTH halves — no orphan live card
      // and no phantom server session on any device.
      void api.liveStop({ contentId: liveId }).catch(() => {});
      void api.deletePost(liveId).catch(() => {});
      liveRollbackContentRef.current = '';
      throw new Error(liveErr
        ? 'Live announcement sync failed: ' + liveErr
        : 'The server refused the live session: ' + presence.error);
    }

    liveContentIdRef.current = liveId;
    liveSourceRef.current = sourceValue;
    setLiveSource(sourceValue);
    liveActiveRef.current = true;

    localStorage.setItem('equyvo_active_live', JSON.stringify(liveContent));
    window.dispatchEvent(new CustomEvent('userWentLive', { detail: liveContent }));

    const existingNotifs = JSON.parse(localStorage.getItem('equyvo_live_notifications') || '[]');
    existingNotifs.unshift({
      id: liveId,
      title: liveTitle,
      user: author.username,
      thumbnail: thumb.url || '',
      source: sourceValue,
      startedAt: new Date().toISOString(),
    });
    localStorage.setItem('equyvo_live_notifications', JSON.stringify(existingNotifs.slice(0, 20)));
    return liveId;
  };

  // Uploads the optional stream cover. Never blocks going live.
  const uploadLiveCover = async () => {
    const thumb = { url: '', publicId: '', resourceType: '', r2Key: '' };
    if (!liveThumbnailFile) return thumb;
    try {
      const up = await runUpload(liveThumbnailFile, 'equyvo/live/thumbnails', { index: 0, count: 1 }, 'Live cover');
      if (up) {
        thumb.url = up.secureUrl;
        thumb.publicId = up.publicId || '';
        thumb.resourceType = up.resourceType;
        thumb.r2Key = up.r2Key || '';
      }
    } catch { /* cover is optional — stream continues */ }
    return thumb;
  };

  const handleStartLive = async (
    source: 'camera' | 'screen' = 'camera',
    scope: 'app' | 'screen' = 'screen',
  ) => {
    if (!liveTitle.trim()) {
      showError('Please enter a title for your live stream');
      return;
    }
    // Studio state is reset per broadcast — a previous session's mute/chat/
    // health flags must never leak into a new one.
    setLiveCaptureScope(scope);
    setLiveStudioMinimized(false);
    setLiveMicMuted(false);
    setLiveChatOpen(true); // Pop-up viewer comments are on for every live.
    setLiveCommentsPanelOpen(false);
    setLiveRelayState('connecting');
    setLiveViewers(0);
    setLiveLatency(null);
    setLiveChunksSaved(0);
    stopLivePreview();
    const mediaDevices = navigator.mediaDevices;
    const isScreen = source === 'screen';
    const nativeScreen = isScreen && isNativeScreenRecorderAvailable();
    if (!mediaDevices && !nativeScreen) {
      showError('Capture is not available in this browser/app. Live needs camera or screen-sharing support.');
      return;
    }
    if (isScreen && !nativeScreen && typeof (mediaDevices as any).getDisplayMedia !== 'function') {
      showError('Screen sharing is not available here. Use Camera & microphone, or open Equyvo in a desktop browser to share a screen/app window.');
      return;
    }
    if (!isScreen && !mediaDevices.getUserMedia) {
      showError('Camera is not available on this device. Live needs app permission to go live.');
      return;
    }

    // SINGLE-FLIGHT: going live twice simultaneously duplicates announcements.
    if (publishLockRef.current) {
      showError('A publish is still running. One at a time, please.');
      return;
    }
    publishLockRef.current = true;
    liveStartCancelledRef.current = false;
    setLiveBusy(true);
    cancelUploadRequestedRef.current = false;
    setIsUploading(true);

    // Show the FULL-SCREEN studio INSTANTLY for BOTH sources. The OS/browser
    // consent picker, native plugin init, cover upload, server announcement
    // and relay handshake all continue BEHIND this screen. Previously only
    // camera set `isRecording` here; screen live waited for every one of those
    // awaits before the studio mounted, which made its interface feel slow.
    setLiveSource(isScreen ? 'screen' : 'camera');
    setLiveNativeScreen(nativeScreen);
    setIsRecording(true);
    setLivePreparing(true);
    setLiveCamExpanded(false);
    liveCamExpandedRef.current = false;
    setLiveCamOffset({ x: 0, y: 0 });
    liveCamPosRef.current = { x: 0.03, y: 0.72 };
    setLiveScreenCamFacing('user');
    liveScreenFacingRef.current = 'user';

    // Open the camera HERE, while the tap's user gesture is still active.
    // Calling getUserMedia after an OS screen-consent await is denied by
    // mobile WebViews — that was why neither the creator nor viewers saw it.
    if (isScreen && liveScreenPip && mediaDevices?.getUserMedia) {
      // ONE camera source for every path: the WebView camera. It feeds the
      // draggable camera window, the live relay (so viewers watch it live),
      // and the replay. The native overlay only shows the LIVE badge.
      try {
        if (nativeScreen) {
          await startExtraCameraRecording();
        } else {
          await ensureLiveCamera('user', true);
          const cam = liveCameraStreamsRef.current.user;
          if (cam) setLiveCameraPreviewStream(cam);
        }
      } catch {
        showError('Could not add your camera — continuing with the screen only.');
      }
    }

    // NATIVE SCREEN PATH — Android MediaProjection / iOS ReplayKit. The OS
    // consent dialog is shown first; denial ends the attempt with no upload.
    if (nativeScreen) {
      setLiveNativeScreen(true);
      try {
        try {
          await startNativeScreenRecording(scope);
        } catch (e) {
          // The studio was opened optimistically — close it when consent fails.
          setIsRecording(false);
          setLivePreparing(false);
          setLiveNativeScreen(false);
          stopFloatingOverlay();
          releaseExtraCamera();
          releaseLiveCameras();
          // Surface the real native error (permission denied, foreground
          // service refused, encoder unavailable) instead of a generic guess.
          const reason = e instanceof Error ? e.message : String(e || '');
          showError(
            /cancel|denied|permission/i.test(reason)
              ? 'Screen recording was cancelled or denied. Nothing was recorded or published. ' + reason
              : 'Could not start screen recording: ' + (reason || 'Unknown error'),
          );
          return;
        }
        // The camera was opened before the consent prompt; the OS now records
        // the screen while the camera is recorded in parallel for the replay.
        // Only the LIVE badge floats outside the app: it is secure, so it is
        // never captured; the camera window stays in the app with one owner.
        try {
          const started = !!liveNativeBridge()?.startFloat?.(false);
          setLiveNativeOverlayActive(started);
        } catch { setLiveNativeOverlayActive(false); }
        const thumb = await uploadLiveCover();
        // Relay the camera live so viewers can actually watch the broadcast
        // while it is happening; the screen replay is attached at the end.
        const hasLiveCamera = !!liveExtraCameraStreamRef.current;
        await commitLiveStart('screen', thumb, hasLiveCamera);
        if (hasLiveCamera) {
          try {
            const relay = await LiveRelay.connect(liveContentIdRef.current, 'broadcaster', {
              onReady: (viewers) => { setLiveViewers(viewers); setLiveRelayState('live'); },
              onViewers: (viewers) => setLiveViewers(viewers),
              onLatency: (ms) => setLiveLatency(ms),
              onReconnecting: (attempt) => setLiveRelayState(attempt > 3 ? 'offline' : 'reconnecting'),
              onEnded: () => setLiveRelayState('offline'),
            });
            liveRelayRef.current = relay;
            await relay.startCapturing(liveExtraCameraStreamRef.current!);
            setLiveRelayState('live');
          } catch {
            setLiveRelayState('offline');
          }
        } else {
          setLiveRelayState('offline');
        }
        setLivePreparing(false); // studio is live; consent + publish finished
        setIsRecording(true);
        recordingStartRef.current = Date.now();
        setIsUploading(false);
        deferredSuccess(liveScreenPip
          ? 'Screen live stream started — your camera is being added alongside the screen.'
          : 'Screen live stream started — your device is recording only what you selected.');
      } catch (err) {
        try { await stopNativeScreenRecording().catch(() => {}); } catch { /* ignore */ }
        liveActiveRef.current = false;
        if (liveContentIdRef.current) {
          void api.liveStop({ contentId: liveContentIdRef.current }).catch(() => {});
          liveContentIdRef.current = '';
        }
        if (liveRollbackContentRef.current) {
          void api.deletePost(liveRollbackContentRef.current).catch(() => {});
          liveRollbackContentRef.current = '';
        }
        try { localStorage.removeItem('equyvo_active_live'); } catch { /* ignore */ }
        window.dispatchEvent(new CustomEvent('userWentOffline', { detail: {} }));
        setIsRecording(false);
        setLiveNativeScreen(false);
        stopFloatingOverlay();
        releaseExtraCamera();
        releaseLiveCameras();
        setLiveRelayState('offline');
        setLiveChatOpen(false);
        setLiveCommentsPanelOpen(false);
        setLiveStudioMinimized(false);
        showError('Could not go live: ' + (err instanceof Error ? err.message : 'Unknown error'));
      } finally {
        setIsUploading(false);
        setLivePreparing(false);
        setUploadProgress(null);
        try { setUploadState({ isUploading: false, progress: null }); } catch { /* ignore */ }
        uploadedKeysForCancelRef.current = [];
        publishLockRef.current = false;
        setLiveBusy(false);
      }
      return;
    }

    // A previous failed native attempt must never leak into this session.
    setLiveNativeScreen(false);
    let mediaStream: MediaStream | null = null;
    let publishedContentId = '';
    try {
      // CAPTURE CONSENT — the OS/browser grants this: camera permission for
      // camera mode, the system share picker for screen mode. No stream, no
      // announcement. There is no way to start a live session without it.
      try {
        if (isScreen) {
          mediaStream = await (mediaDevices as any).getDisplayMedia({
            video: {
              // Whole-device capture when the browser supports the hint; the
              // OS picker still has final say (and may offer a single app).
              displaySurface: scope === 'screen' ? 'monitor' : undefined,
              frameRate: { ideal: 30, max: 30 },
            },
            audio: true,
            systemAudio: 'include',
          } as any);
          // Web cannot use FLAG_SECURE. If the browser reports that the
          // broadcaster selected this very tab, stop instead of publishing a
          // video full of our own controls.
          const surface = String((mediaStream.getVideoTracks()[0]?.getSettings?.() as any)?.displaySurface || '');
          if (surface === 'tab' || surface === 'browser') {
            mediaStream.getTracks().forEach((t) => t.stop());
            mediaStream = null;
            showError('You selected this Equyvo tab. Pick a different app/window (or Entire screen) so Equyvo controls never appear in your recording.');
            setIsRecording(false);
            setLivePreparing(false);
            setIsUploading(false);
            try { setUploadState({ isUploading: false, progress: null }); } catch { /* ignore */ }
            return;
          }
          // Optional streamer camera PiP: composite the device camera INTO the
          // shared screen frame before recording/relaying. If the camera is
          // denied, the live continues with the plain screen share.
          liveRawScreenRef.current = mediaStream;
          if (liveScreenPip && mediaDevices?.getUserMedia) {
            try {
              mediaStream = await buildScreenWithCameraPip(mediaStream);
            } catch (e) {
              releaseScreenPip();
              releaseLiveCameras();
              showError('Could not add your camera — continuing with the screen only.');
            }
          }
        } else {
          // Open the requested camera first, then (optionally) the second one.
          // Both feed a single canvas stream so flipping/swapping never has to
          // rebuild the recorder or the real-time relay.
          const main = await ensureLiveCamera(liveFacing, true);
          liveAudioStreamRef.current = main;
          liveMainFacingRef.current = liveFacing;
          setLiveMainFacing(liveFacing);
          if (liveDualCamera) {
            const other: 'user' | 'environment' = liveFacing === 'user' ? 'environment' : 'user';
            try {
              await ensureLiveCamera(other, false);
              livePipFacingRef.current = other;
              setLivePipFacing(other);
            } catch {
              showError('A second camera is not available here — continuing with one camera.');
              setLiveDualCamera(false);
            }
          }
          mediaStream = buildLiveCompositeStream();
        }
      } catch (error) {
        const name = error instanceof Error ? error.name : '';
        if (isScreen) {
          showError(
            name === 'NotAllowedError' || name === 'AbortError'
              ? 'Screen sharing was cancelled or denied. Nothing was recorded or published.'
              : 'Could not start screen sharing. Nothing was recorded or published.',
          );
        } else if (name === 'NotAllowedError') {
          showError('Camera and microphone access denied. Allow access in your device/app settings to go live.');
        } else if (name === 'NotFoundError') {
          showError('No camera or microphone found. Please connect a device to go live.');
        } else {
          showError('Failed to access camera/microphone. Please check your device permissions.');
        }
        setIsRecording(false); // close the optimistically-opened studio
        setLivePreparing(false);
        setIsUploading(false);
        try { setUploadState({ isUploading: false, progress: null }); } catch { /* ignore */ }
        return;
      }

      if (liveStartCancelledRef.current) {
        try { mediaStream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
        stopLiveCapture();
        return;
      }

      if (!mediaStream.getTracks().some((t) => t.kind === 'video')) {
        throw new Error('No video was captured. Allow a camera or pick a screen/window to share.');
      }
      setStream(mediaStream);
      liveStreamRef.current = mediaStream;
      // Show the same camera feed in the studio window when it was added.
      if (isScreen && liveScreenPip && liveCameraStreamsRef.current.user) {
        setLiveCameraPreviewStream(liveCameraStreamsRef.current.user);
      }

      if (isScreen) {
        // A user stopping from the browser's "Stop sharing" chip must end the
        // Equyvo session too — no phantom live badge on viewer devices.
        // Watch the ORIGINAL screen track: with camera PiP the published stream
        // is a canvas track, which never fires "ended" on its own.
        (liveRawScreenRef.current?.getVideoTracks() || mediaStream.getVideoTracks()).forEach((track) => {
          track.onended = () => {
            if (!liveActiveRef.current) return;
            showError('Screen sharing stopped — ending your live session.');
            liveEndHandlerRef.current();
          };
        });
      } else {
        // Flash capability belongs to the RAW camera track, not the canvas
        // track we hand to the recorder/relay.
        const rawTrack = liveCameraStreamsRef.current[liveMainFacingRef.current]?.getVideoTracks()[0];
        const caps = (rawTrack?.getCapabilities?.() || {}) as { torch?: boolean };
        setLiveTorchSupported(!!caps.torch);
        setLiveTorch(false);
        rawTrack.onended = () => {
          if (!liveActiveRef.current) return;
          showError('Your camera disconnected — ending your live session.');
          liveEndHandlerRef.current();
        };
      }

      // Probe containers instead of hard-coded vp9 webm (Android WebViews).
      let recorder: MediaRecorder;
      try {
        recorder = startRecorder(mediaStream, 1000);
      } catch (e) {
        throw new Error('This device cannot start live recording. Update Android System WebView or try again. ' + (e instanceof Error ? e.message : ''));
      }
      recorderMimeRef.current = recorder.mimeType || pickRecorderMime();

      const thumb = await uploadLiveCover();
      if (liveStartCancelledRef.current) {
        stopLiveCapture();
        return;
      }
      setUploadProgress(null);
      const liveSourceValue: 'camera' | 'screen' = isScreen ? 'screen' : 'camera';
      const liveId = await commitLiveStart(liveSourceValue, thumb);
      publishedContentId = liveId;
      if (liveStartCancelledRef.current) {
        // The session was accepted but the host already ended it — roll it
        // back immediately so no dead "live" card survives.
        void api.liveStop({ contentId: liveId }).catch(() => {});
        void api.deletePost(liveId).catch(() => {});
        liveRollbackContentRef.current = '';
        liveContentIdRef.current = '';
        liveActiveRef.current = false;
        try { localStorage.removeItem('equyvo_active_live'); } catch { /* ignore */ }
        window.dispatchEvent(new CustomEvent('userWentOffline', { detail: {} }));
        stopLiveCapture();
        return;
      }
      setLivePreparing(false); // studio is fully ready (camera + server live)

      // Real-time relay: viewers can watch the captured stream NOW, while the
      // recorder/progressive uploader continues to build the saved replay.
      // A relay failure never cancels the broadcast — replay still uploads.
      try {
        const relay = await LiveRelay.connect(liveId, 'broadcaster', {
          onReady: (viewers) => { setLiveViewers(viewers); setLiveRelayState('live'); },
          onViewers: (viewers) => setLiveViewers(viewers),
          onLatency: (ms) => setLiveLatency(ms),
          onReconnecting: (attempt) => { setLiveRelayState(attempt > 3 ? 'offline' : 'reconnecting'); },
          onEnded: () => setLiveRelayState('offline'),
        });
        liveRelayRef.current = relay;
        await relay.startCapturing(mediaStream);
        setLiveRelayState('live');
      } catch (e) {
        setLiveRelayState('offline');
        console.warn('Real-time live relay unavailable:', e);
      }

      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunks.push(event.data);
          liveChunkChunksRef.current.push(event.data);
        }
      };
      recorder.onstop = () => {
        const mime = (recorderMimeRef.current || 'video/webm').split(';')[0];
        const blob = new Blob(chunks, { type: mime });
        handleSaveRecording(blob, liveId);
      };
      // An encoder crash must end the broadcast cleanly instead of leaving a
      // "LIVE" badge with no video being produced.
      recorder.onerror = () => {
        if (!liveActiveRef.current) return;
        showError('Live recording stopped unexpectedly — ending your session and saving the replay.');
        liveEndHandlerRef.current();
      };

      setMediaRecorder(recorder);
      liveRecorderRef.current = recorder;
      setRecordedChunks(chunks);

      // timeslice → periodic ondataavailable → progressive secure upload.
      // startRecorder() already started it with a probed container.
      recordingStartRef.current = Date.now();
      setIsRecording(true);
      setIsUploading(false);
      try { setUploadState({ isUploading: false, progress: null }); } catch { /* ignore */ }
      liveChunkSeqRef.current = 0;
      liveChunkChunksRef.current = [];
      liveChunkTimerRef.current = setInterval(() => { void uploadLiveChunk(); }, 15000);

      deferredSuccess(
        isScreen
          ? 'Screen live stream started — your share permission was required and the session is being recorded.'
          : 'Live stream started! Followers have been notified.',
      );
    } catch (err) {
      // Roll back EVERYTHING so the UI never shows a fake live session.
      stopLiveCapture();
      releaseLiveCameras();
      setIsRecording(false); // studio was opened optimistically for camera
      setLivePreparing(false);
      liveActiveRef.current = false;
      if (liveContentIdRef.current) {
        void api.liveStop({ contentId: liveContentIdRef.current }).catch(() => {});
        liveContentIdRef.current = '';
      }
      // If the content row was written but the session never went live, remove
      // it so no dead "live" card is left in anyone's feed.
      const orphanId = liveRollbackContentRef.current || publishedContentId;
      if (orphanId) {
        void api.deletePost(orphanId).catch(() => {});
        liveRollbackContentRef.current = '';
      }
      setLiveNativeScreen(false);
      setLiveRelayState('offline');
      setLiveChatOpen(false);
      setLiveCommentsPanelOpen(false);
      setLiveStudioMinimized(false);
      try { localStorage.removeItem('equyvo_active_live'); } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent('userWentOffline', { detail: {} }));
      showError('Could not go live: ' + (err instanceof Error ? err.message : 'Unknown error'));
    } finally {
      setIsUploading(false);
      setLivePreparing(false);
      setUploadProgress(null);
      try { setUploadState({ isUploading: false, progress: null }); } catch { /* ignore */ }
      uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
      setLiveBusy(false);
    }
  };

  const performEndLive = async () => {
    const contentId = liveContentIdRef.current;
    // The camera studio can be opened before the server accepts the session.
    // Ending during that window just tears down local capture — no phantom
    // "live" row exists yet, so there is nothing to finalize remotely.
    if (!contentId && !liveNativeScreen) {
      // Cancel the in-flight start so it cannot publish after this teardown.
      liveStartCancelledRef.current = true;
      liveActiveRef.current = false;
      setIsRecording(false);
      setLivePreparing(false);
      stopLiveCapture();
      releaseLiveCameras();
      setStream(null);
      setMediaRecorder(null);
      setLiveChatOpen(false);
      setLiveCommentsPanelOpen(false);
      setLiveStudioMinimized(false);
      return;
    }
    // Mark inactive BEFORE stopping tracks: track.onended / recorder.onerror
    // listeners must not interpret our own teardown as an unexpected loss.
    liveActiveRef.current = false;
    setLiveRelayState('offline');
    // Stop real-time delivery first; viewers see a clean "ended" state.
    try { liveRelayRef.current?.close(); } catch { /* ignore */ }
    liveRelayRef.current = null;

    // Native screen capture writes a file (no MediaRecorder stream). The
    // studio closes INSTANTLY; stopping the device recorder, uploading the
    // file and finalizing the session all continue in the background.
    if (liveNativeScreen && isNativeScreenRecorderAvailable()) {
      const nativeTitle = liveTitle;
      setIsRecording(false);
      setLiveNativeScreen(false);
      stopFloatingOverlay();
      liveActiveRef.current = false;
      liveStreamRef.current = null;
      liveRecorderRef.current = null;
      try { if (liveChunkTimerRef.current) clearInterval(liveChunkTimerRef.current); } catch { /* ignore */ }
      liveChunkTimerRef.current = null;
      try { localStorage.removeItem('equyvo_active_live'); } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent('userWentOffline', { detail: { title: nativeTitle } }));
      deferredSuccess('Live stream ended — saving replay…');
      setLiveTitle('');
      setLiveDescription('');
      setLiveThumbnailFile(null);
      setLiveThumbnailPreview('');
      liveContentIdRef.current = '';
      liveRollbackContentRef.current = '';
      setLiveChatOpen(false);
      setLiveCommentsPanelOpen(false);
      setLiveStudioMinimized(false);
      stopLivePreview();
      // Stop the parallel camera recording; its saved chunks are added to the
      // screen replay below. The preview window closes with the studio.
      releaseExtraCamera();
      void (async () => {
        let saved = false;
        try {
          const result = await stopNativeScreenRecording();
          if (result.error || !result.url) {
            showError('The device could not save the screen recording' +
              (result.error ? ': ' + result.error : '.') + ' The live session has ended.');
          } else {
            const blob = await nativeRecordingToBlob(result.url);
            const finalBlob = await composeRecordingsWithCamera(blob);
            await handleSaveRecording(finalBlob, contentId);
            saved = true;
          }
        } catch (e) {
          showError('Could not upload the screen recording: ' + (e instanceof Error ? e.message : 'Unknown error'));
        }
        try { await api.liveStop({ contentId }); } catch { /* best-effort */ }
        if (saved) deferredSuccess('Live stream ended — replay uploaded!');
      })();
      return;
    }

    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }

    if (stream) {
      stream.getTracks().forEach(track => track.stop());
    }

    // Stop capture synchronously, close the studio immediately, and flush
    // the final segment + server presence in the background. Network I/O must
    // never delay the "End live" button from responding.
    if (liveChunkTimerRef.current) {
      clearInterval(liveChunkTimerRef.current);
      liveChunkTimerRef.current = null;
    }
    setIsRecording(false);
    setMediaRecorder(null);
    setStream(null);
    liveActiveRef.current = false;
    liveStreamRef.current = null;
    liveRecorderRef.current = null;
    try { localStorage.removeItem('equyvo_active_live'); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('userWentOffline', {
      detail: { title: liveTitle }
    }));
    deferredSuccess('Live stream ended — saving replay…');
    setLiveTitle('');
    setLiveDescription('');
    setLiveThumbnailFile(null);
    setLiveThumbnailPreview('');
    liveContentIdRef.current = '';
    liveRollbackContentRef.current = '';
    setLiveNativeScreen(false);
    stopFloatingOverlay();
    setLiveChatOpen(false);
    setLiveCommentsPanelOpen(false);
    setLiveStudioMinimized(false);
    setLivePreparing(false);
    stopLivePreview();
    releaseScreenPip();
    try { liveRawScreenRef.current?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    liveRawScreenRef.current = null;
    releaseLiveCameras();
    void (async () => {
      try { await uploadLiveChunk(contentId); } catch { /* best-effort */ }
      try { await api.liveStop({ contentId }); } catch { /* best-effort */ }
    })();
  };

  // Single-flight end: a system-level stop event and a button tap can arrive
  // together. Only the first one runs the upload/finalize sequence.
  const handleEndLive = async () => {
    if (liveEndingRef.current) return;
    liveEndingRef.current = true;
    try {
      await performEndLive();
    } finally {
      liveEndingRef.current = false;
    }
  };

  useEffect(() => {
    liveEndHandlerRef.current = () => { void handleEndLive(); };
  }, [handleEndLive]);

  // Hardware/gesture back closes the open live chat panel FIRST — it must
  // never silently navigate away from (or end) an active broadcast.
  const closeLiveCommentsPanel = React.useCallback(() => {
    if (!liveCommentsPanelOpen) return false;
    setLiveCommentsPanelOpen(false);
    return true;
  }, [liveCommentsPanelOpen]);
  useBackOverlay(liveCommentsPanelOpen, closeLiveCommentsPanel);

  // ── Minimize to the single in-app floating pill ─────────────────────────
  // Only one pill exists now: when the studio is minimized the whole studio
  // collapses into a fixed, floating LIVE button. The old second (system
  // overlay) pill was removed — no "display over other apps" permission needed.
  const minimizeLiveStudio = () => setLiveStudioMinimized(true);
  const expandLiveStudio = () => setLiveStudioMinimized(false);

  // ── In-live camera controls (same camera-capture UX as the Camera tab) ───
  const toggleLiveMic = () => {
    const nextMuted = !liveMicMuted;
    try {
      liveStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !nextMuted; });
    } catch { /* ignore */ }
    setLiveMicMuted(nextMuted);
  };

  const flipLiveCamera = async () => {
    const current = liveMainFacingRef.current;
    const next: 'user' | 'environment' = current === 'user' ? 'environment' : 'user';
    try {
      // Reuse the second camera when dual mode is on; otherwise open it now.
      // Because the recorder/relay see the stable canvas stream, the switch is
      // instant and never interrupts the broadcast.
      if (!liveCameraStreamsRef.current[next]) await ensureLiveCamera(next, false);
      if (livePipFacingRef.current === next) {
        livePipFacingRef.current = current;
        setLivePipFacing(current);
      }
      liveMainFacingRef.current = next;
      setLiveMainFacing(next);
      setLiveFacing(next);
      const caps = (liveCameraStreamsRef.current[next]?.getVideoTracks()[0]?.getCapabilities?.() || {}) as { torch?: boolean };
      setLiveTorchSupported(!!caps.torch);
      setLiveTorch(false);
    } catch {
      showError('This device cannot open the other camera right now. Try again or use both-camera mode.');
    }
  };

  const toggleLiveDualCamera = async () => {
    if (livePipFacingRef.current) {
      const pip = livePipFacingRef.current;
      livePipFacingRef.current = null;
      setLivePipFacing(null);
      setLiveDualCamera(false);
      try { liveCameraStreamsRef.current[pip]?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
      liveCameraStreamsRef.current[pip] = null;
      liveCameraVideosRef.current[pip] = null;
      return;
    }
    const main = liveMainFacingRef.current;
    const other: 'user' | 'environment' = main === 'user' ? 'environment' : 'user';
    try {
      await ensureLiveCamera(other, false);
      livePipFacingRef.current = other;
      setLivePipFacing(other);
      setLiveDualCamera(true);
    } catch {
      showError('This device cannot run both cameras at once — continuing with one camera.');
    }
  };

  const swapLivePipCamera = () => {
    const main = liveMainFacingRef.current;
    const pip = livePipFacingRef.current;
    if (!pip) return;
    liveMainFacingRef.current = pip;
    livePipFacingRef.current = main;
    setLiveMainFacing(pip);
    setLivePipFacing(main);
    setLiveFacing(pip);
  };

  const toggleLiveTorch = async () => {
    const facing = liveMainFacingRef.current;
    const track = liveCameraStreamsRef.current[facing]?.getVideoTracks()[0];
    if (!track) return;
    try {
      await (track as any).applyConstraints({ advanced: [{ torch: !liveTorch }] });
      setLiveTorch((v) => !v);
    } catch {
      showError('Flash is not available on this camera.');
    }
  };

  // If the user stops capture from the system UI ("Stop sharing" / ReplayKit
  // done), end the Equyvo live session too — no phantom live badge.
  useEffect(() => {
    const onNativeStop = () => {
      if (liveActiveRef.current && liveNativeScreen) void handleEndLive();
    };
    window.addEventListener('equyvo:nativeScreenStopped', onNativeStop);
    return () => window.removeEventListener('equyvo:nativeScreenStopped', onNativeStop);
  }, [liveNativeScreen, liveTitle]);

  const handleSaveRecording = async (blob: Blob, liveSessionId?: string) => {
    setLiveBusy(true);
    // Container follows the probe result ('video/mp4' on Android WebView,
    // 'video/webm' elsewhere) so the persisted extension matches the bytes.
    const mime = (blob.type || recorderMimeRef.current || 'video/webm').split(';')[0];
    const ext = extForMime(mime);
    const file = new File([blob], `live-stream-${Date.now()}.${ext}`, { type: mime });
    const secs = recordingStartRef.current
      ? Math.max(1, Math.round((Date.now() - recordingStartRef.current) / 1000))
      : undefined;

    setIsUploading(true);
    setUploadProgress({ phase: 'uploading', pct: 1 });
    let liveUploadResult: UploadResult | null = null;
    try {
      const { data, error } = await api.uploadFile(file, 'equyvo/live', (p) => setUploadProgress({
        phase: p.phase === 'done' ? 'done' : 'uploading',
        pct: p.phase === 'done' ? 100 : Math.max(1, Math.min(99, p.total > 0 ? Math.round((p.loaded / p.total) * 100) : 50)),
      }), { duration: secs });
      if (error) throw new Error(error);
      liveUploadResult = data || null;
      try { if (data?.publicId) uploadedKeysForCancelRef.current.push(String(data.publicId)); } catch {}
      setUploadProgress({ phase: 'done', pct: 100 });
    } catch (err) {
      showError('Live recording upload failed — the raw recording was saved to your device. Try again later.' + (err instanceof Error ? ` (${err.message})` : ''));
    }
    // Keep the completed bar visible briefly so 100% is actually seen.
    setTimeout(() => {
      setIsUploading(false);
      setUploadProgress(null);
      try { setUploadState({ isUploading: false, progress: null }); } catch {}
    }, 400);

    if (!liveUploadResult?.secureUrl) {
      // NEVER persist a video item without its playable URL — that is what
      // made live replays render as broken "image" cards before.
      setLiveBusy(false);
      return;
    }

    const liveThumbnail = getThumbnailFromUpload(liveUploadResult);
    const newUploadedVideo: UploadedVideo = {
      id: Date.now().toString(),
      title: liveTitle || `Live Stream ${new Date().toLocaleString()}`,
      fileName: file.name,
      fileSize: file.size,
      duration: secs
        ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
        : (liveUploadResult.duration
          ? `${Math.floor(liveUploadResult.duration / 60)}:${String(Math.floor(liveUploadResult.duration % 60)).padStart(2, '0')}`
          : '0:00'),
      thumbnail: liveThumbnail,
      videoUrl: liveUploadResult.secureUrl,
      publicId: liveUploadResult.publicId || '',
      resourceType: liveUploadResult.resourceType,
      r2Key: liveUploadResult.r2Key || '',
      uploadDate: new Date(),
      isPrivate: contentVisibility !== 'public',
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      watchTime: 0,
      engagement: 0
    };

    // ONE card: turn the original live post into the replay post in place.
    // Creating a second post and deleting the first produced two videos in
    // feeds whenever the delete raced with a refresh.
    let converted = false;
    if (liveSessionId) {
      try {
        const { error: updateErr } = await api.updatePost(liveSessionId, {
          id: liveSessionId,
          type: 'video',
          contentType: 'video',
          content: newUploadedVideo.title,
          title: liveTitle || newUploadedVideo.title,
          description: liveDescription || newUploadedVideo.title,
          image: '',
          media: liveUploadResult.secureUrl,
          thumbnail: liveThumbnail,
          videoUrl: liveUploadResult.secureUrl,
          mediaType: 'video',
          duration: secs || liveUploadResult.duration,
          publicId: newUploadedVideo.publicId,
          resourceType: newUploadedVideo.resourceType,
          r2Key: newUploadedVideo.r2Key,
          isLive: false,
          live: false,
        });
        converted = !updateErr;
      } catch { /* fall back to a fresh post */ }
    }
    if (converted && liveSessionId) {
      newUploadedVideo.id = liveSessionId;
    } else {
      const persistErr = await persistContent({
        id: newUploadedVideo.id,
        type: 'video',
        content: newUploadedVideo.title,
        title: liveTitle || newUploadedVideo.title,
        description: liveDescription || newUploadedVideo.title,
        image: '',
        media: liveUploadResult.secureUrl,
        thumbnail: liveThumbnail,
        videoUrl: liveUploadResult.secureUrl,
        mediaType: 'video',
        duration: secs || liveUploadResult.duration,
        publicId: newUploadedVideo.publicId,
        resourceType: newUploadedVideo.resourceType,
        r2Key: newUploadedVideo.r2Key,
      });
      if (persistErr) showError('Replay saved locally but feed sync failed: ' + persistErr);
    }
    setUploadedVideos(prev => [...prev, newUploadedVideo]);

    // Attach the final replay URL + real duration to the server-side live
    // session so viewers can play the recorded stream from any device.
    if (liveSessionId) {
      try {
        const { error: finalizeErr } = await api.liveFinalize({
          contentId: liveSessionId,
          mediaUrl: liveUploadResult.secureUrl,
          duration: secs || liveUploadResult.duration || 0,
        });
        if (finalizeErr) console.warn('Live replay finalize failed:', finalizeErr);
      } catch (e) {
        console.warn('Live replay finalize failed:', e);
      }
      if (!converted) {
        // Fallback path created a new post: remove the old live card.
        try {
          const { error: deleteErr } = await api.deletePost(liveSessionId);
          if (!deleteErr) {
            markDeletedLocally(liveSessionId);
            window.dispatchEvent(new CustomEvent('feedRefresh'));
          }
        } catch (e) {
          console.warn('Could not remove the finished live card:', e);
        }
      }
    }
    // Refresh feeds even when the card was converted in place so every
    // device sees the replay instead of a stale live badge.
    window.dispatchEvent(new CustomEvent('feedRefresh'));

    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch { /* local download is a convenience — never fatal */ }
    deferredSuccess('Live replay saved to your profile.');
    setLiveBusy(false);
  };

  // ── Camera tab: capture photos/videos straight from the device camera ────
  // Captures route into the chosen composer (story/photo/video/moment) via
  // the same queues the picker fills, so posting flows stay identical.

  const stopCamera = () => {
    try { cameraAudioMixRef.current?.dispose(); } catch { /* ignore */ }
    cameraAudioMixRef.current = null;
    if (cameraTimerRef.current) {
      clearInterval(cameraTimerRef.current);
      cameraTimerRef.current = null;
    }
    try {
      if (cameraRecorderRef.current && cameraRecorderRef.current.state !== 'inactive') {
        cameraRecorderRef.current.stop();
      }
    } catch { /* ignore */ }
    cameraRecorderRef.current = null;
    cameraChunksRef.current = [];
    try {
      cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
    } catch { /* ignore */ }
    cameraStreamRef.current = null;
    setCameraReady(false);
    setIsCapturing(false);
    setCameraRecordSecs(0);
    setCameraMusicOnly(false);
  };

  const startCamera = async (facing: 'environment' | 'user' = cameraFacing) => {
    setCameraError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera is not supported on this device.');
      return;
    }
    try {
      stopCamera();
      const ms = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facing === 'environment' ? { ideal: 'environment' } : { ideal: 'user' } },
        audio: true,
      });
      cameraStreamRef.current = ms;
      setCameraFacing(facing);
       const track = ms.getVideoTracks()[0];
       const caps = (track?.getCapabilities?.() || {}) as { torch?: boolean };
       setCameraTorchSupported(!!caps.torch);
       setCameraTorch(false);
      if (cameraVideoRef.current) {
        cameraVideoRef.current.srcObject = ms;
        try { await cameraVideoRef.current.play(); } catch { /* autoplay policy — user gesture will resume */ }
      }
      setCameraReady(true);
    } catch (e) {
      if (e instanceof Error) {
        if (e.name === 'NotAllowedError') setCameraError('Camera access denied. Allow camera access for Equyvo in your device settings.');
        else if (e.name === 'NotFoundError') setCameraError('No camera was found on this device.');
        else setCameraError('Camera could not start. Please try again.');
      } else setCameraError('Camera could not start. Please try again.');
    }
  };

  const flipCamera = () => {
    void startCamera(cameraFacing === 'environment' ? 'user' : 'environment');
  };
  const toggleCameraTorch = async () => {
    const track = cameraStreamRef.current?.getVideoTracks?.()[0];
    if (!track) return;
    try {
      await (track as any).applyConstraints({ advanced: [{ torch: !cameraTorch }] });
      setCameraTorch((v) => !v);
    } catch {
      showError('Flash is not available on this camera.');
    }
  };

  const capturePhoto = async (): Promise<File | null> => {
    const v = cameraVideoRef.current;
    if (!v || !v.videoWidth) {
      showError('Camera is not ready yet. Try again.');
      return null;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) { showError('Capture failed. Please try again.'); return null; }
      if (cameraFacing === 'user') {
        // Mirror the saved shot so it matches the mirrored preview UX.
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92));
      if (!blob || blob.size === 0) { showError('Capture failed. Please try again.'); return null; }
      return new File([blob], `camera-photo-${Date.now()}.jpg`, { type: 'image/jpeg' });
    } catch {
      showError('Capture failed. Please try again.');
      return null;
    }
  };

  /** Send a captured file into the composer the user chose in the camera tab. */
  const routeCameraFile = (file: File) => {
    if (!file || !(isImageFile(file) || isVideoFile(file))) {
      showError('Captured file is not a supported image or video.');
      return;
    }
    if (file.size === 0) {
      showError('Captured file is empty. Please try again.');
      return;
    }
    const isImage = isImageFile(file);
    const isVideo = isVideoFile(file);
    let dest = cameraDest;
    // Keep type/destination consistent: a video can't go to Photos, an image
    // can't go to Videos/Moments (moments are video-only).
    if (isVideo && dest === 'photo') dest = 'video';
    if (isImage && dest === 'video') dest = 'photo';
    if (isImage && dest === 'moment') dest = 'photo';
    setCameraDest(dest);
    // Clear other media so camera capture directly goes to the chosen section
    setStoryFiles([]);
    setPhotoFiles([]);
    setVideoFiles([]);
    setMomentFiles([]);
    setThoughtVideo(null);
    clearStoryThumb();
    clearVideoThumb();
    clearMomentThumb();
    clearThoughtThumb();
    switch (dest) {
      case 'story':
        setStoryFiles([file]);
        break;
      case 'photo':
        setPhotoFiles([file]);
        break;
      case 'video':
        setVideoFiles([file]);
        break;
      case 'moment':
        setMomentFiles([file]);
        break;
      case 'thought':
        setThoughtVideo(file);
        break;
    }
    setActiveTab(dest);
    deferredSuccess(`Capture added to ${dest === 'photo' ? 'Photos' : dest === 'video' ? 'Videos' : dest === 'story' ? 'Stories' : dest === 'thought' ? 'Thoughts' : 'Moments'} section. Review and post.`);
  };

  const handleCameraCapture = async () => {
    if (publishLockRef.current) return;
    publishLockRef.current = true;
      cancelUploadRequestedRef.current = false;
    try {
      const file = await capturePhoto();
      if (file) routeCameraFile(file);
    } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
      uploadedKeysForCancelRef.current = [];
      publishLockRef.current = false;
    }
  };

  const handleCameraRecordToggle = async () => {
    const ms = cameraStreamRef.current;
    if (!ms) {
      void startCamera();
      return;
    }
    if (cameraRecorderRef.current && cameraRecorderRef.current.state !== 'inactive') {
      try { cameraRecorderRef.current.stop(); } catch { /* ignore */ }
      return;
    }
    try {
      // Instagram-style: when external audio is selected for a Moment/Photo
      // capture, mix it into the recording stream so it is audible in the
      // clip (and monitor it to the speakers) while the user taps REC.
      let recorderStream = ms;
      if (externalAudioAllowed('camera') && externalAudio && isReusableAudio(externalAudio)) {
        try {
          const mix = await attachExternalAudioToRecording(externalAudio, ms);
          cameraAudioMixRef.current = mix;
          recorderStream = mix.stream;
          setCameraMusicOnly(true);
        } catch {
          setCameraMusicOnly(false);
          showError('Could not mix the selected audio — recording without it.');
        }
      }
      const rec = startRecorder(recorderStream);
      cameraRecorderRef.current = rec;
      cameraMimeRef.current = rec.mimeType || pickRecorderMime();
      cameraChunksRef.current = [];
      cameraStartRef.current = Date.now();
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) cameraChunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        try { cameraAudioMixRef.current?.dispose(); } catch { /* ignore */ }
        cameraAudioMixRef.current = null;
        setCameraMusicOnly(false);
        if (cameraTimerRef.current) { clearInterval(cameraTimerRef.current); cameraTimerRef.current = null; }
        setIsCapturing(false);
        const secs = Math.max(1, Math.round((Date.now() - cameraStartRef.current) / 1000));
        setCameraRecordSecs(0);
        const mime = (cameraMimeRef.current || 'video/webm').split(';')[0];
        const blob = new Blob(cameraChunksRef.current, { type: mime });
        cameraChunksRef.current = [];
        cameraRecorderRef.current = null;
        if (!blob.size) {
          showError('Recording came out empty. Please try again.');
          return;
        }
        // Big local safety: never hand the composer an unrecordable giant.
        if (blob.size > 500 * 1024 * 1024) {
          showError(`Recording is ${Math.round(blob.size / (1024 * 1024))}MB — clips up to 500MB are supported.`);
          return;
        }
        const file = new File([blob], `camera-video-${Date.now()}.${extForMime(mime)}`, { type: mime });
        Object.defineProperty(file, 'duration', { value: secs });
        routeCameraFile(file);
      };
      rec.start(1000);
      setIsCapturing(true);
      setCameraRecordSecs(0);
      cameraTimerRef.current = setInterval(() => {
        setCameraRecordSecs(Math.max(1, Math.round((Date.now() - cameraStartRef.current) / 1000)));
      }, 1000);
    } catch {
      try { cameraAudioMixRef.current?.dispose(); } catch { /* ignore */ }
      cameraAudioMixRef.current = null;
      setCameraMusicOnly(false);
      showError('Video recording is not supported on this device. Try capturing a photo instead.');
    }
  };

  // Camera stream follows the tab: ON when the camera tab is active, stopped
  // otherwise (and on unmount) so the privacy indicator is never left on.
  useEffect(() => {
    if (activeTab === 'camera') {
      void startCamera();
    } else {
      stopCamera();
    }
    return () => { stopCamera(); };
  }, [activeTab]);

  const handleDeleteScheduledPost = (id: string) => {
    setScheduledPosts(prev => prev.filter(post => post.id !== id));
    deferredSuccess('Scheduled post deleted successfully!');
  };

  const handleDeleteDraftPost = (id: string) => {
    setDraftPosts(prev => prev.filter(post => post.id !== id));
    deferredSuccess('Draft deleted successfully!');
  };

  // ---- Custom thumbnails (upload a separate one, or adjust the current) ----
  // Works for videos, stories, photos and moments. The cropped image is
  // uploaded, then saved on the published post so feeds, profile and search
  // all show it. Live streams keep theirs locally until you go live.

  const patchLocalThumb = (id: string, url: string) => {
    try {
      const saved = localStorage.getItem('userProfile');
      if (!saved) return;
      const profile = JSON.parse(saved);
      if (!Array.isArray(profile.posts)) return;
      let changed = false;
      profile.posts = profile.posts.map((p: unknown) => {
        const post = p as Record<string, unknown>;
        if (post && String(post.id) === String(id)) {
          changed = true;
          return { ...post, thumbnail: url };
        }
        return post;
      });
      if (changed) localStorage.setItem('userProfile', JSON.stringify(profile));
    } catch {
      /* ignore */
    }
  };

  const handleThumbCropComplete = async (file: File) => {
    const t = thumbCrop?.target;
    setThumbCrop(null);
    if (!t) return;
    const busyKey = `${t.kind}:${t.id}`;
    setThumbBusyId(busyKey);
    try {
      if (t.kind === 'live') {
        // Live isn't published yet — keep the file; go-live uploads it.
        if (liveThumbnailPreview.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(liveThumbnailPreview);
          } catch {
            /* ignore */
          }
        }
        setLiveThumbnailFile(file);
        setLiveThumbnailPreview(URL.createObjectURL(file));
        deferredSuccess('Stream thumbnail updated');
        return;
      }
      if (t.kind === 'pending-video' || t.kind === 'pending-moment' || t.kind === 'pending-thought' || t.kind === 'pending-story') {
        // Pre-publish thumbnails aren't posted yet — keep the cropped file
        // locally; the post handler uploads it and uses it as the poster.
        const previewUrl = URL.createObjectURL(file);
        if (t.kind === 'pending-video') {
          if (videoThumbPreview.startsWith('blob:')) {
            try { URL.revokeObjectURL(videoThumbPreview); } catch { /* ignore */ }
          }
          setVideoThumbFile(file);
          setVideoThumbPreview(previewUrl);
          deferredSuccess('Video thumbnail set — it will be used when you post.');
        } else if (t.kind === 'pending-moment') {
          if (momentThumbPreview.startsWith('blob:')) {
            try { URL.revokeObjectURL(momentThumbPreview); } catch { /* ignore */ }
          }
          setMomentThumbFile(file);
          setMomentThumbPreview(previewUrl);
          deferredSuccess('Moment cover set — it will be used when you post.');
        } else if (t.kind === 'pending-thought') {
          if (thoughtThumbPreview.startsWith('blob:')) {
            try { URL.revokeObjectURL(thoughtThumbPreview); } catch { /* ignore */ }
          }
          setThoughtThumbFile(file);
          setThoughtThumbPreview(previewUrl);
          deferredSuccess('Thought thumbnail set — it will be used when you post.');
        } else {
          if (storyThumbPreview.startsWith('blob:')) {
            try { URL.revokeObjectURL(storyThumbPreview); } catch { /* ignore */ }
          }
          setStoryThumbFile(file);
          setStoryThumbPreview(previewUrl);
          deferredSuccess('Story cover set — it will be used when you post.');
        }
        return;
      }
      const up = isImageFile(file) ? await compressImage(file) : file;
      const { data, error } = await api.uploadFile(up, 'equyvo/thumbnails');
      if (error || !data?.secureUrl) throw new Error(error || 'Thumbnail upload failed');
      const url = data.secureUrl;
      if (t.kind === 'video') {
        setUploadedVideos((prev) => prev.map((v) => (v.id === t.id ? { ...v, thumbnail: url } : v)));
      } else if (t.kind === 'photo') {
        setUploadedPhotos((prev) => prev.map((p) => (p.id === t.id ? { ...p, thumbnail: url } : p)));
      } else if (t.kind === 'story') {
        setUploadedStories((prev) => prev.map((s) => (s.id === t.id ? { ...s, thumbnail: url } : s)));
      } else if (t.kind === 'thought') {
        setUploadedThoughts((prev) => prev.map((x) => (x.id === t.id ? { ...x, thumbnail: url } : x)));
      } else {
        setUploadedMoments((prev) => prev.map((m) => (m.id === t.id ? { ...m, thumbnail: url } : m)));
      }
      const { error: updateError } =
        t.kind === 'story'
          ? await api.updateStory(t.id, { thumbnail: url })
          : t.kind === 'moment'
            ? await api.updateMoment(t.id, { thumbnail: url })
            : t.kind === 'thought'
              ? await api.updateThought(t.id, { thumbnail: url })
              : await api.updatePost(t.id, { thumbnail: url });
      if (updateError) throw new Error(updateError);
      patchLocalThumb(t.id, url);
      try {
        window.dispatchEvent(new CustomEvent('feedRefresh'));
      } catch {
        /* ignore */
      }
      deferredSuccess('Thumbnail updated everywhere');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      showError(msg || "Couldn't update the thumbnail. Please try again.");
    } finally { try { setIsUploading(false); setUploadProgress(null); setUploadState({ isUploading: false, progress: null }); } catch {}
      setThumbBusyId(null);
    }
  };

  const thumbBusy = (kind: ThumbKind, id: string) => thumbBusyId === `${kind}:${id}`;

  const handleEditDraftPost = (draft: DraftPost) => {
    // Load draft content back into form
    try {
      switch (draft.type) {
        case 'story':
          setStoryFiles(draft.content?.files || []);
          if (draft.content?.caption) {
            setTimeout(() => {
              const el = document.getElementById('story-caption') as HTMLTextAreaElement | null;
              if (el) el.value = draft.content.caption;
            }, 0);
          }
          setActiveTab('story');
          break;
        case 'text-story':
          setTextStoryContent(draft.content?.content || '');
          setTextStoryBackground(draft.content?.background || '#000000');
          setTextStoryColor(draft.content?.color || '#FFFFFF');
          setActiveTab('text-story');
          break;
        case 'thought':
          setThoughtContent(draft.content?.content || '');
          setThoughtVideo(draft.content?.video || null);
          setActiveTab('thought');
          break;
        case 'photos':
          setPhotoFiles(draft.content?.files || []);
          setPhotoCaption(draft.content?.caption || '');
          setExternalAudio(isReusableAudio(draft.content?.externalAudio) ? draft.content.externalAudio : null);
          setActiveTab('photo');
          break;
        case 'videos':
          setVideoFiles(draft.content?.files || []);
          setVideoCaption(draft.content?.caption || '');
          setActiveTab('video');
          break;
        case 'moments':
          setMomentFiles(draft.content?.files || []);
          setMomentContent(draft.content?.content || '');
          setExternalAudio(isReusableAudio(draft.content?.externalAudio) ? draft.content.externalAudio : null);
          setActiveTab('moment');
          break;
        case 'live':
          setLiveTitle(draft.content?.title || '');
          setLiveDescription(draft.content?.description || '');
          setActiveTab('live');
          break;
        default:
          showError('This draft type cannot be edited yet.');
          return;
      }
    } catch {
      showError('Failed to load draft.');
      return;
    }
    // Remove the draft after loading
    handleDeleteDraftPost(draft.id);
  };

  // Latest handler references (updated every render) so the scheduler can
  // invoke the current closure with fresh state.
  const latestHandlersRef = useRef<any>(null);
  latestHandlersRef.current = {
    handlePostStory, handlePostTextStory, handlePostThought, handlePostPhotos,
    handlePostVideos, handlePostLive, handlePostMoment,
  };

  // Restore a scheduled record's media into the form and publish it now.
  const runScheduledPost = async (post: ScheduledPost) => {
    const content = (post?.content || {}) as any;
    switch (post.type) {
      case 'story':
        setStoryFiles(content.files || []);
        if (content.caption) {
          setTimeout(() => {
            const el = document.getElementById('story-caption') as HTMLTextAreaElement | null;
            if (el) el.value = content.caption;
          }, 0);
        }
        await new Promise((r) => setTimeout(r, 120));
        await latestHandlersRef.current?.handlePostStory?.('post');
        break;
      case 'text-story':
        setTextStoryContent(content.content || '');
        setTextStoryBackground(content.background || '#000000');
        setTextStoryColor(content.color || '#FFFFFF');
        await new Promise((r) => setTimeout(r, 120));
        await latestHandlersRef.current?.handlePostTextStory?.('post');
        break;
      case 'thought':
        setThoughtContent(content.content || '');
        setThoughtVideo(content.video || null);
        await new Promise((r) => setTimeout(r, 120));
        await latestHandlersRef.current?.handlePostThought?.('post');
        break;
      case 'photos':
        setPhotoFiles(content.files || []);
        setPhotoCaption(content.caption || '');
        setExternalAudio(isReusableAudio(content.externalAudio) ? content.externalAudio : null);
        await new Promise((r) => setTimeout(r, 120));
        await latestHandlersRef.current?.handlePostPhotos?.('post');
        break;
      case 'videos':
        setVideoFiles(content.files || []);
        setVideoCaption(content.caption || '');
        await new Promise((r) => setTimeout(r, 120));
        await latestHandlersRef.current?.handlePostVideos?.('post');
        break;
      case 'moments':
        setMomentFiles(content.files || []);
        setMomentContent(content.content || '');
        setExternalAudio(isReusableAudio(content.externalAudio) ? content.externalAudio : null);
        await new Promise((r) => setTimeout(r, 120));
        await latestHandlersRef.current?.handlePostMoment?.('post');
        break;
      case 'live':
        setLiveTitle(content.title || '');
        setLiveDescription(content.description || '');
        await new Promise((r) => setTimeout(r, 120));
        await latestHandlersRef.current?.handlePostLive?.('post');
        break;
      default:
        throw new Error('Unknown scheduled type');
    }
  };

  const scheduledPostsRef = useRef<ScheduledPost[]>(scheduledPosts);
  scheduledPostsRef.current = scheduledPosts;

  // Auto-publish scheduler: polls every 15s (and on visibility) and publishes
  // any scheduled post whose time has arrived.
  useEffect(() => {
    if (!storeReady) return;
    let cancelled = false;

    const tick = async () => {
      if (cancelled) return;
      const now = Date.now();
      const due = (scheduledPostsRef.current || []).filter(
        (p: ScheduledPost) => p.status === 'scheduled' && new Date(p.scheduledTime).getTime() <= now,
      );
      for (const post of due) {
        // mark as processing to avoid duplicate triggers
        setScheduledPosts((prev) =>
          prev.map((p) => (p.id === post.id ? { ...p, status: 'posted' } : p)),
        );
        try {
          await runScheduledPost(post);
        } catch (err) {
          console.error('Scheduled publish failed:', err);
          setScheduledPosts((prev) =>
            prev.map((p) => (p.id === post.id ? { ...p, status: 'failed' } : p)),
          );
        }
      }
    };

    const id = window.setInterval(tick, 10000);    // initial check after load
    const initial = window.setTimeout(tick, 2000);
    const onVis = () => { if (document.visibilityState === 'visible') void tick(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      window.clearTimeout(initial);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [storeReady]);

  const formatFileSize = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const formatScheduledTime = (date: Date) => {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  };

  // ── Full-screen LIVE studio ─────────────────────────────────────────────
  // Camera live is the camera-capture interface reused for a broadcast: the
  // preview fills the screen, flip/flash/mic controls stay in the same places,
  // and the shutter becomes END LIVE. There is deliberately NO "Send to"
  // story/photo menu here — once you are live the destination is the stream.
  // Viewer comments pop up and drift over the preview as they arrive (the
  // same persistent ledger the audience uses). Screen live shares the studio:
  // FLAG_SECURE (native) keeps
  // every Equyvo control out of the saved video while leaving it visible here.
  if (isRecording && (liveSource === 'camera' || liveSource === 'screen') && !liveStudioMinimized) {
    const isScreenLive = liveSource === 'screen';
    const liveRoomId = liveContentIdRef.current || '';
    return (
      <div className="fixed inset-0 z-[120] bg-black text-white">
        {/* Captured feed. Camera fills the screen like the Camera tab; a web
            screen share is contained so the whole shared surface is visible. */}
        <video
          ref={liveVideoRef}
          autoPlay
          muted
          playsInline
          className={`absolute inset-0 h-full w-full ${isScreenLive ? 'object-contain' : 'object-cover'}`}
        />
        {livePreparing && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/80 text-sm text-white/80">
            <Loader2 className="h-8 w-8 animate-spin" />
            {isScreenLive ? (
              <>
                <p>Getting your screen studio ready…</p>
                <p className="max-w-xs text-center text-xs text-white/50">
                  Choose the app or screen in the system prompt that appears. The studio is already open — you are live the moment you allow it.
                  {liveScreenPip ? ' Allow camera access if asked so viewers can see you beside the screen.' : ''}
                </p>
              </>
            ) : (
              <>
                <p>Starting your camera… your studio is ready.</p>
                <p className="max-w-xs text-center text-xs text-white/50">Allow camera and microphone access if your device asks.</p>
              </>
            )}
          </div>
        )}
        {/* Draggable camera window shown while sharing a screen. The same
            window is drawn into the recorded video at the same position. */}
        {isScreenLive && liveScreenPip && !livePreparing && (
          <div
            onPointerDown={onCamPointerDown}
            onPointerMove={onCamPointerMove}
            onPointerUp={onCamPointerUp}
            onPointerCancel={onCamPointerUp}
            className={`absolute z-[28] touch-none overflow-hidden rounded-2xl border-2 border-white/80 bg-black shadow-2xl ${
              liveCamExpanded ? 'inset-2' : 'aspect-video w-40 sm:w-56'
            }`}
            style={liveCamExpanded ? undefined : {
              left: Math.max(0, Math.min((window.innerWidth || 400) - 170, 12 + liveCamOffset.x)),
              bottom: Math.max(0, Math.min((window.innerHeight || 800) - 180, 100 - liveCamOffset.y)),
            }}
          >
            {/* The camera fills the ENTIRE window. Controls are small floating
                chips over the corners, never a separate half-window panel. */}
            <video
              ref={liveCameraPreviewRef}
              autoPlay
              muted
              playsInline
              className="absolute inset-0 h-full w-full bg-black object-cover"
            />
            <div className="eq-fullscreen-close-safe absolute right-1 flex gap-1">
              <button
                type="button"
                data-cam-rotate
                onClick={() => void rotateScreenCamera()}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-sm font-semibold text-white backdrop-blur active:scale-95"
                title="Switch front / rear camera"
                aria-label="Switch camera"
              >
                ↻
              </button>
              <button
                type="button"
                data-cam-expand
                onClick={() => setLiveCamExpanded((v) => {
                  liveCamExpandedRef.current = !v;
                  return !v;
                })}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-sm font-semibold text-white backdrop-blur active:scale-95"
                title={liveCamExpanded ? 'Shrink camera' : 'Expand camera'}
                aria-label={liveCamExpanded ? 'Shrink camera' : 'Expand camera'}
              >
                {liveCamExpanded ? '⤡' : '⤢'}
              </button>
            </div>
          </div>
        )}
        {/* Tap-to-swap hit area matches the PiP rectangle drawn into the canvas
            (right 3%, top 30%, 30% wide, 22% tall). */}
        {!isScreenLive && liveDualCamera && livePipFacing && !livePreparing && (
          <button
            type="button"
            onClick={swapLivePipCamera}
            title="Swap the front and back camera views"
            className="absolute right-[3%] top-[30%] z-[26] h-[22%] w-[30%] rounded-2xl border-2 border-white/70 shadow-lg active:scale-95"
          >
            <span className="absolute bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur">
              Tap to swap
            </span>
          </button>
        )}
        {isScreenLive && liveNativeScreen && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/95 px-8 text-center">
            <ScreenShare className="h-12 w-12 text-blue-400" />
            <p className="text-lg font-semibold">Screen recording is live</p>
            <p className="max-w-sm text-sm text-white/60">
              {liveCaptureScope === 'app'
                ? 'Only the app window you selected is being recorded. Equyvo is hidden from the video — open the app you want to share, your controls stay here.'
                : 'Your entire device screen is being recorded. Equyvo controls stay visible to you but are excluded from the video.'}
            </p>
            <p className="text-xs text-white/40">Stop anytime from this screen or the recording notification.</p>
          </div>
        )}

        {/* Status strip: uptime, audience, delivery health, title, chat/minimize */}
        {!liveStudioMinimized && (
          <div className="eq-fullscreen-top-safe pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-wrap items-start gap-2 px-4 pb-4">
            <span className="pointer-events-auto inline-flex items-center gap-2 rounded-full bg-red-600 px-3 py-1.5 text-xs font-semibold shadow-lg">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-white" /> LIVE {fileVideoFormatSecs(liveElapsed)}
            </span>
            <span className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs backdrop-blur">
              <Users className="h-3.5 w-3.5" /> {liveViewers}
            </span>
            <span className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs backdrop-blur">
              {liveRelayState === 'offline' ? <WifiOff className="h-3.5 w-3.5 text-red-400" /> : <Wifi className="h-3.5 w-3.5 text-emerald-400" />}
              {liveRelayState === 'live' ? 'Streaming' : liveRelayState === 'reconnecting' ? 'Reconnecting…' : liveRelayState === 'offline' ? 'Saving only' : 'Connecting…'}
              {liveLatency != null && <span className="text-white/60">· {liveLatency}ms</span>}
            </span>
            <span className="hidden max-w-[22rem] truncate rounded-full bg-black/60 px-3 py-1.5 text-xs backdrop-blur sm:inline-block">
              {liveTitle || 'Live now'}
            </span>
            <div className="pointer-events-auto ml-auto flex items-center gap-2">
              {!isScreenLive && (
                <button
                  type="button"
                  onClick={() => void toggleLiveDualCamera()}
                  title={liveDualCamera ? 'Turn off the second camera' : 'Show both cameras (vlog view)'}
                  className={`inline-flex items-center gap-1 rounded-full px-3 py-2 text-xs font-semibold backdrop-blur ${
                    liveDualCamera ? 'bg-blue-500 text-white' : 'bg-black/60 text-white/90 hover:bg-black/80'
                  }`}
                >
                  <Camera className="h-4 w-4" />
                  <span className="hidden sm:inline">Dual cam</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setLiveCommentsPanelOpen(true)}
                aria-label="Open full comments"
                className="rounded-full bg-black/60 p-2.5 backdrop-blur hover:bg-black/80"
              >
                <MessageCircle className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={minimizeLiveStudio}
                aria-label="Minimize to floating live pill"
                title="Minimize to floating live pill"
                className="rounded-full bg-black/60 p-2.5 backdrop-blur hover:bg-black/80"
              >
                <Minimize2 className="h-5 w-5" />
              </button>
            </div>
          </div>
        )}

        {/* Camera flash sits where the Camera tab's torch control sits. */}
        {!isScreenLive && liveTorchSupported && !liveStudioMinimized && (
          <Button
            size="icon"
            variant="ghost"
            onClick={() => void toggleLiveTorch()}
            title={liveTorch ? 'Flash on' : 'Flash off'}
            className={`absolute right-4 top-[max(4.75rem,calc(var(--native-safe-top,0px)+1rem),calc(env(safe-area-inset-top,0px)+1rem))] z-20 h-11 w-11 rounded-full ${
              liveTorch ? 'bg-amber-400/30 text-amber-300' : 'bg-black/60 text-white hover:bg-black/80'
            }`}
          >
            <Zap className="h-5 w-5" />
          </Button>
        )}

        {/* Bottom control strip mirrors the Camera tab: flip on the left,
            the big shutter (now END LIVE) in the middle, mic on the right. */}
        {!liveStudioMinimized && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/45 to-transparent px-4 pb-[max(env(safe-area-inset-bottom),1.5rem)] pt-12">
            {isScreenLive && (
              <div className="pointer-events-auto mx-auto mb-5 flex max-w-lg flex-col items-center gap-1 text-center">
                <span className="inline-flex items-center gap-2 rounded-full bg-blue-500/20 px-3 py-1 text-[11px] font-medium text-blue-200 ring-1 ring-blue-400/40">
                  <ShieldCheck className="h-3.5 w-3.5" /> Equyvo is hidden from your recording
                </span>
                <p className="text-[11px] text-white/55">
                  {liveCaptureScope === 'app'
                    ? 'Only the selected app is recorded.'
                    : 'Your whole device screen is recorded.'}{' '}
                  These controls stay visible to you.
                </p>
              </div>
            )}
            {!isScreenLive && liveChunksSaved > 0 && (
              <p className="pointer-events-auto mb-3 text-center text-[11px] text-emerald-300/80">
                Replay secured · {liveChunksSaved} segment{liveChunksSaved === 1 ? '' : 's'} uploaded
              </p>
            )}
            <div className="pointer-events-auto flex items-center justify-center gap-8">
              {isScreenLive ? (
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => setLiveCommentsPanelOpen(true)}
                  title="Open full comments"
                  className="h-12 w-12 rounded-full bg-black/60 text-white hover:bg-black/80"
                >
                  <MessageCircle className="h-6 w-6" />
                </Button>
              ) : (
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => void flipLiveCamera()}
                  title="Flip camera"
                  className="h-12 w-12 rounded-full bg-black/60 text-white hover:bg-black/80"
                >
                  <SwitchCamera className="h-6 w-6" />
                </Button>
              )}
              <button
                type="button"
                onClick={() => void handleEndLive()}
                aria-label="End live"
                title="End live and save replay"
                className="relative flex h-20 w-20 items-center justify-center rounded-full border-4 border-white shadow-2xl transition active:scale-95"
              >
                <span className="flex h-16 w-16 items-center justify-center rounded-full bg-red-600">
                  <Square className="h-6 w-6 text-white" fill="white" />
                </span>
              </button>
              {isScreenLive ? (
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={minimizeLiveStudio}
                  title="Minimize to floating pill"
                  className="h-12 w-12 rounded-full bg-black/60 text-white hover:bg-black/80"
                >
                  <Minimize2 className="h-6 w-6" />
                </Button>
              ) : (
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={toggleLiveMic}
                  title={liveMicMuted ? 'Unmute microphone' : 'Mute microphone'}
                  className={`h-12 w-12 rounded-full ${
                    liveMicMuted ? 'bg-red-600/80 text-white' : 'bg-black/60 text-white hover:bg-black/80'
                  }`}
                >
                  {liveMicMuted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
                </Button>
              )}
            </div>
            <p className="pointer-events-auto mt-3 text-center text-[11px] text-white/55">
              Tap the red button to end the live and save the replay
            </p>
          </div>
        )}

        {/* "Overflowing" chat: viewer comments pop up and drift over the live
            video as they arrive. Tapping one (or the chat button) opens the
            normal, full comments interface below. */}
        {liveChatOpen && liveRoomId && (
          <LiveChatOverlay
            contentId={liveRoomId}
            enabled={liveChatOpen}
            onCommentClick={() => setLiveCommentsPanelOpen(true)}
          />
        )}
        {liveCommentsPanelOpen && liveRoomId && (
          <div className="absolute inset-y-0 right-0 z-40 w-[min(92vw,340px)] shadow-[-16px_0_48px_rgba(0,0,0,0.55)]">
            <LiveChatPanel
              contentId={liveRoomId}
              onClose={() => setLiveCommentsPanelOpen(false)}
              onEndLive={() => void handleEndLive()}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4 md:space-y-6 w-full px-4 sm:px-6 lg:px-8 pb-8 md:pb-6 lg:pb-8">
      <h1 className="text-lg md:text-2xl lg:text-3xl font-bold">Create New Content</h1>

      {/* Content management now lives on the Profile page Manage tab. */}

      {/* Upload audience */}
      {/* Upload audience */}
      <Card>
        <CardContent className="p-3 md:p-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Eye className="h-4 w-4 text-muted-foreground" />
              Who can see your uploads
            </div>
            <div className="flex gap-2" role="radiogroup" aria-label="Who can see your uploads">
              {([
                { value: 'public', label: 'Everyone', hint: 'Shown across the app' },
                { value: 'followers', label: 'Followers', hint: 'Followers only' },
              ] as const).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={contentVisibility === opt.value}
                  title={opt.hint}
                  onClick={() => setContentVisibilityState(opt.value)}
                  className={`rounded-lg border px-3 py-1.5 text-xs md:text-sm font-medium transition-colors ${
                    contentVisibility === opt.value
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Content Type Selection */}
      <Card>
        <CardHeader>
          <CardTitle>What would you like to create?</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-8 gap-4">
          <Button
            variant={activeTab === 'story' ? 'default' : 'outline'}
            className="flex flex-col h-28 items-center justify-center gap-2 hover:scale-105 transition-transform duration-200"
            onClick={() => setActiveTab('story')}
          >
            <Camera className="h-8 w-8 text-pink-500" />
            <span>Story</span>
            <span className="text-xs text-muted-foreground">24hr</span>
          </Button>
          <Button
            variant={activeTab === 'text-story' ? 'default' : 'outline'}
            className="flex flex-col h-28 items-center justify-center gap-2 hover:scale-105 transition-transform duration-200"
            onClick={() => setActiveTab('text-story')}
          >
            <Text className="h-8 w-8 text-blue-400" />
            <span>Text Story</span>
            <span className="text-xs text-muted-foreground">24hr</span>
          </Button>
          <Button
            variant={activeTab === 'thought' ? 'default' : 'outline'}
            className="flex flex-col h-28 items-center justify-center gap-2 hover:scale-105 transition-transform duration-200"
            onClick={() => setActiveTab('thought')}
          >
            <Brain className="h-8 w-8 text-purple-500" />
            <span>Thought</span>
            <span className="text-xs text-muted-foreground">&lt;5min</span>
          </Button>
          <Button
            variant={activeTab === 'photo' ? 'default' : 'outline'}
            className="flex flex-col h-28 items-center justify-center gap-2 hover:scale-105 transition-transform duration-200"
            onClick={() => setActiveTab('photo')}
          >
            <ImageIcon className="h-8 w-8 text-blue-500" />
            <span>Photos</span>
            <span className="text-xs text-muted-foreground">Post</span>
          </Button>
          <Button
            variant={activeTab === 'video' ? 'default' : 'outline'}
            className="flex flex-col h-28 items-center justify-center gap-2 hover:scale-105 transition-transform duration-200"
            onClick={() => setActiveTab('video')}
          >
            <Film className="h-8 w-8 text-green-500" />
            <span>Videos</span>
            <span className="text-xs text-muted-foreground">Long</span>
          </Button>
          <Button
            variant={activeTab === 'live' ? 'default' : 'outline'}
            className="flex flex-col h-28 items-center justify-center gap-2 hover:scale-105 transition-transform duration-200"
            onClick={() => { setLivePortrait(false); setActiveTab('live'); }}
          >
            <Zap className="h-8 w-8 text-red-500 fill-red-500 animate-pulse" />
            <span>Go Live!</span>
            <span className="text-xs text-muted-foreground">Stream</span>
          </Button>
          <Button
            variant={activeTab === 'moment' ? 'default' : 'outline'}
            className="flex flex-col h-28 items-center justify-center gap-2 hover:scale-105 transition-transform duration-200"
            onClick={() => setActiveTab('moment')}
          >
            <Video className="h-8 w-8 text-orange-500" />
            <span>Moments</span>
            <span className="text-xs text-muted-foreground">Clips</span>
          </Button>
          <Button
            variant={activeTab === 'camera' ? 'default' : 'outline'}
            className="flex flex-col h-28 items-center justify-center gap-2 hover:scale-105 transition-transform duration-200"
            onClick={() => setActiveTab('camera')}
          >
            <Camera className="h-8 w-8 text-teal-500" />
            <span>Camera</span>
            <span className="text-xs text-muted-foreground">Capture</span>
          </Button>
          {planEntitlements?.liveMoments && (
            <Button
              variant={activeTab === 'live' && livePortrait ? 'default' : 'outline'}
              className="flex flex-col h-28 items-center justify-center gap-2 hover:scale-105 transition-transform duration-200"
              onClick={() => { setLivePortrait(true); setActiveTab('live'); }}
            >
              <Video className="h-8 w-8 text-rose-500" />
              <span>Live Moments</span>
              <span className="text-xs text-muted-foreground">Portrait</span>
            </Button>
          )}
        </CardContent>
      </Card>

      {/* Publish progress: exact byte-level bar for every composer tab while
          one upload network is active (chunked flow reports real progress). */}
      {!liveBusy && isUploading && uploadProgress && uploadProgress.phase !== 'done' && (
        <div className="fixed bottom-24 left-4 right-4 z-50 rounded-lg border border-primary/30 bg-background/95 backdrop-blur px-4 py-3 space-y-2 shadow-lg" role="status" aria-live="polite">
          <div className="flex items-center justify-between text-xs font-medium">
            <span className="text-primary">
              {uploadProgress.phase === 'screening'
                ? 'Checking content safety…'
                : uploadProgress.phase === 'processing'
                  ? 'Processing media…'
                  : uploadProgress.phase === 'uploading'
                    ? 'Uploading…'
                    : uploadProgress.phase === 'finalizing'
                      ? 'Finishing up…'
                      : 'Almost done…'}
            </span>
            <span className="text-muted-foreground tabular-nums">{uploadProgress.pct}%</span>
            <button type="button" onClick={handleCancelUpload} className="ml-2 rounded-md border border-destructive/40 px-2 py-0.5 text-[11px] font-medium text-destructive hover:bg-destructive/10">Cancel</button>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-all duration-300"
              style={{ width: `${uploadProgress.pct}%` }}
            />
          </div>
          <p className="text-[11px] leading-tight text-muted-foreground">
            Large videos upload safely in the background — keep this page open. You can post again as soon as this finishes.
          </p>
        </div>
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab}>

        {/* Story Upload */}
        <TabsContent value="story" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Camera className="h-5 w-5" />
                Create Story (24 hours)
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                Share photos, videos, GIFs, or text that disappear after 24 hours
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* File Upload Area */}
              <div className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-8 text-center">
                <Upload className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-lg font-semibold mb-2">Upload Story Content</p>
                <p className="text-sm text-muted-foreground mb-4">
                  Photos, Videos, or GIFs
                </p>
                <Input
                  type="file"
                  accept="image/*,video/*"
                  multiple
                  onChange={(e) => { const picked = e.target.files ? Array.from(e.target.files) : null; e.target.value = ''; void handleFileUpload(picked, 'story'); }}
                  className="max-w-xs mx-auto"
                />
              </div>

              {/* Selected files: file name + live preview before posting */}
              {storyFiles.length > 0 && (
                <div className="space-y-2">
                  <h4 className="font-semibold">Selected Files ({storyFiles.length}):</h4>
                  {storyFiles.map((file, index) => (
                    <div key={`${file.name}-${file.size}-${index}`} className="flex items-center justify-between p-3 border rounded-lg gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <LocalMediaThumb file={file} />
                        <div className="min-w-0">
                          <p className="text-sm font-medium truncate max-w-[220px]" title={file.name}>{file.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {isImageFile(file) ? 'Image' : 'Video'} • {(file.size / (1024 * 1024)).toFixed(1)} MB
                          </p>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveFile(index, 'story')}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              {/* Story Caption */}
              <div>
                <Label htmlFor="story-caption">Add Caption (Optional)</Label>
                <Textarea
                  id="story-caption"
                  placeholder="What's happening in your story?"
                  className="mt-1"
                />
                <Input
                  placeholder="Add hashtag (type word, press Enter)"
                  className="mt-1 h-8 text-xs"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const word = (e.currentTarget.value || '').trim().replace(/^#/, '');
                      if (word) {
                        const el = document.getElementById('story-caption') as HTMLTextAreaElement | null;
                        if (el) el.value = (el.value ? el.value + ' ' : '') + '#' + word;
                      }
                      e.currentTarget.value = '';
                    }
                  }}
                />
              </div>

              {/* Story Cover — separate thumbnail section, like Live */}
              <div>
                <Label>Story Cover (optional)</Label>
                <p className="text-xs text-muted-foreground mb-2">
                  Upload a separate cover for video stories. Photos use the photo itself unless you override it here.
                  A cover requires its story media — select media first.
                </p>
                <div className="mt-1 flex items-center gap-4">
                  {storyThumbPreview ? (
                    <div className="flex items-center gap-2">
                      <div className="relative w-20 h-32 rounded-lg overflow-hidden border">
                        <img src={storyThumbPreview} alt="Story cover preview" className="w-full h-full object-cover" />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="absolute top-1 right-1 h-6 w-6 bg-black/50 hover:bg-black/70 text-white"
                          onClick={clearStoryThumb}
                        >
                          <X className="h-3 w-3" />
                        </Button>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => openThumbAdjust('pending-story', 'pending-story', storyThumbPreview)}
                        className="flex items-center gap-1"
                        title="Crop and reposition this cover"
                      >
                        <Crop className="h-4 w-4" />
                        Adjust
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={storyFiles.length === 0}
                        title={storyFiles.length === 0 ? 'Select story media first — a cover needs its media' : 'Upload a separate cover'}
                        onClick={() => openPendingThumbPicker('pending-story')}
                      >
                        <Upload className="h-4 w-4 mr-2" />
                        Upload Cover
                      </Button>
                      <span className="text-xs text-muted-foreground">Recommended: 720x1280</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col sm:flex-row gap-2">
                <Button onClick={() => handlePostStory('post')} disabled={isUploading || storyFiles.length === 0} className="w-full sm:flex-1">
                  {isUploading ? 'Posting…' : 'Post Story'}
                </Button>
                <Button
                  onClick={() => {
                    setCurrentContentType('story');
                    openScheduleModal();
                  }}
                  disabled={isUploading}
                  variant="outline"
                  className="w-full sm:flex-1"
                >
                  <Calendar className="h-4 w-4 mr-2" />
                  Schedule
                </Button>
                <Button
                  onClick={() => handlePostStory('draft')}
                  disabled={isUploading || storyFiles.length === 0}
                  variant="secondary"
                  className="w-full sm:flex-1"
                >
                  Save as Draft
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Text Story Upload */}
        <TabsContent value="text-story" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Text className="h-5 w-5" />
                Create Text Story (24 hours)
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                Share text with custom colors and backgrounds that disappear after 24 hours
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Poll toggle button */}
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant={textStoryPollMode ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => {
                    setTextStoryPollMode((v) => !v);
                    if (!textStoryPollMode) {
                      setTextStoryPollQuestion(textStoryContent || '');
                      if (textStoryPollOptions.length < 2) setTextStoryPollOptions(['', '']);
                    }
                  }}
                >
                  <BarChart3 className="h-4 w-4 mr-2" />
                  {textStoryPollMode ? 'Poll mode on' : 'Add Poll'}
                </Button>
                {textStoryPollMode && (
                  <span className="text-xs text-muted-foreground">Create a poll as a text story</span>
                )}
              </div>

              {textStoryPollMode ? (
                <div className="space-y-3">
                  <div>
                    <Label>Poll description</Label>
                    <Textarea
                      placeholder="Ask a question..."
                      value={textStoryPollQuestion}
                      onChange={(e) => setTextStoryPollQuestion(e.target.value)}
                      className="mt-1"
                      rows={2}
                    />
                  </div>
                  {textStoryPollOptions.map((opt, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <Textarea
                        placeholder={`Option ${idx + 1}`}
                        value={opt}
                        onChange={(e) => {
                          const next = [...textStoryPollOptions];
                          next[idx] = e.target.value;
                          setTextStoryPollOptions(next);
                        }}
                        className="mt-1"
                        rows={1}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={textStoryPollOptions.length <= 2}
                        onClick={() => {
                          const next = textStoryPollOptions.filter((_, i) => i !== idx);
                          setTextStoryPollOptions(next.length >= 2 ? next : ['', '']);
                        }}
                        title="Remove option"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setTextStoryPollOptions((prev) => [...prev, ''])}
                    >
                      <Plus className="h-4 w-4 mr-1" /> Add option
                    </Button>
                    {textStoryPollOptions.length > 2 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setTextStoryPollOptions((prev) => prev.slice(0, -1))}
                      >
                        <Trash2 className="h-4 w-4 mr-1" /> Remove last
                      </Button>
                    )}
                  </div>
                </div>
              ) : (
                <>
              {/* Story Preview */}
              <div
                className="w-full h-64 rounded-lg flex items-center justify-center p-8 text-center"
                style={{
                  backgroundColor: textStoryBackground,
                  color: textStoryColor
                }}
              >
                <p className="text-lg font-medium break-words">
                  {textStoryContent || 'Your text will appear here...'}
                </p>
              </div>

              {/* Text Input */}
              <div>
                <Label htmlFor="text-story-content">Your Text</Label>
                <Textarea
                  id="text-story-content"
                  placeholder="What's on your mind?"
                  value={textStoryContent}
                  onChange={(e) => setTextStoryContent(e.target.value)}
                  className="mt-1"
                  rows={3}
                  maxLength={200}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  {textStoryContent.length}/200 characters
                </p>
                <Input
                  placeholder="Add hashtag (type word, press Enter)"
                  className="mt-1 h-8 text-xs"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const word = (e.currentTarget.value || '').trim().replace(/^#/, '');
                      if (word) setTextStoryContent((prev) => (prev ? prev + ' ' : '') + '#' + word);
                      e.currentTarget.value = '';
                    }
                  }}
                />
              </div>

              {/* Color Options */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="text-color">Text Color</Label>
                  <div className="flex gap-2 mt-1">
                    <Input
                      type="color"
                      id="text-color"
                      value={textStoryColor}
                      onChange={(e) => setTextStoryColor(e.target.value)}
                      className="w-16 h-10 p-1"
                    />
                    <Input
                      type="text"
                      value={textStoryColor}
                      onChange={(e) => setTextStoryColor(e.target.value)}
                      placeholder="#FFFFFF"
                      className="w-full sm:flex-1"
                    />
                  </div>
                </div>
                <div>
                  <Label htmlFor="bg-color">Background Color</Label>
                  <div className="flex gap-2 mt-1">
                    <Input
                      type="color"
                      id="bg-color"
                      value={textStoryBackground}
                      onChange={(e) => setTextStoryBackground(e.target.value)}
                      className="w-16 h-10 p-1"
                    />
                    <Input
                      type="text"
                      value={textStoryBackground}
                      onChange={(e) => setTextStoryBackground(e.target.value)}
                      placeholder="#000000"
                      className="w-full sm:flex-1"
                    />
                  </div>
                </div>
              </div>

              {/* Quick Background Templates */}
              <div>
                <Label>Quick Backgrounds</Label>
                <div className="grid grid-cols-6 gap-2 mt-2">
                  {[
                    { bg: '#000000', color: '#FFFFFF', name: 'Black' },
                    { bg: '#FFFFFF', color: '#000000', name: 'White' },
                    { bg: '#FF6B6B', color: '#FFFFFF', name: 'Red' },
                    { bg: '#4ECDC4', color: '#000000', name: 'Green' },
                    { bg: '#45B7D1', color: '#FFFFFF', name: 'Blue' },
                    { bg: '#FFA07A', color: '#000000', name: 'Orange' },
                    { bg: '#98D8C8', color: '#000000', name: 'Mint' },
                    { bg: '#FFD93D', color: '#000000', name: 'Yellow' },
                    { bg: '#6C5CE7', color: '#FFFFFF', name: 'Purple' },
                    { bg: '#FF69B4', color: '#000000', name: 'Pink' },
                    { bg: '#20B2AA', color: '#FFFFFF', name: 'Teal' },
                    { bg: '#795548', color: '#FFFFFF', name: 'Brown' },
                  ].map((template, index) => (
                    <button
                      key={index}
                      className="w-10 h-10 rounded border-2 border-gray-200 hover:border-gray-400 transition-colors"
                      style={{ backgroundColor: template.bg }}
                      onClick={() => {
                        setTextStoryBackground(template.bg);
                        setTextStoryColor(template.color);
                      }}
                      title={template.name}
                    />
                  ))}
                </div>
              </div>

              {/* Box color for poll / chat-with-creator boxes */}
              <div>
                <Label>Box color</Label>
                <Select value={textStoryBoxColor} onValueChange={(v) => setTextStoryBoxColor(v as 'auto' | 'white' | 'black')}>
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto (match background)</SelectItem>
                    <SelectItem value="white">White box</SelectItem>
                    <SelectItem value="black">Black box</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Chat with audience (only for Everyone / Followers) */}
              {(
                <div className="rounded-lg border border-border p-3 space-y-2">
                  <label className="flex items-center gap-2 text-sm font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={textStoryChatWithAudience}
                      onChange={(e) => setTextStoryChatWithAudience(e.target.checked)}
                      className="h-4 w-4"
                    />
                    Chat with audience
                  </label>
                  <p className="text-xs text-muted-foreground">
                    Adds a chat box to your story for 24 hours so viewers can message you.
                  </p>
                  {textStoryChatWithAudience && (
                    <Input
                      value={textStoryChatPrompt}
                      onChange={(e) => setTextStoryChatPrompt(e.target.value)}
                      placeholder="Chat with your creator"
                      maxLength={60}
                    />
                  )}
                  <Button
                      type="button"
                      variant="secondary"
                      className="w-full"
                      disabled={isUploading}
                      onClick={async () => {
                        const prompt = (textStoryChatPrompt || 'Chat with your creator').trim();
                        const ok = window.confirm('Post a "Chat with your creator" story? Viewers (except you) can ask questions and you can reply in your next story.');
                        if (!ok) return;
                        setTextStoryChatWithAudience(true);
                        await handlePostTextStory('post', prompt, true);
                      }}
                    >
                      Post "Chat with your creator" story
                    </Button>
                </div>
              )}

              </>
              )}
              {/* Text Story Thumbnail */}
              <div>
                <Label>Thumbnail (optional)</Label>
                <p className="text-xs text-muted-foreground mb-2">Shown as the story cover in feeds.</p>
                <div className="mt-1 flex items-center gap-4">
                  {textStoryThumbPreview ? (
                    <div className="flex items-center gap-2">
                      <div className="relative w-24 h-16 rounded-lg overflow-hidden border">
                        <img src={textStoryThumbPreview} alt="Thumbnail preview" className="w-full h-full object-cover" />
                        <Button type="button" variant="ghost" size="icon" className="absolute top-1 right-1 h-6 w-6 bg-black/50 hover:bg-black/70 text-white" onClick={() => { if (textStoryThumbPreview.startsWith('blob:')) URL.revokeObjectURL(textStoryThumbPreview); setTextStoryThumbFile(null); setTextStoryThumbPreview(''); }}>
                          <X className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => {
                        const input = document.createElement('input');
                        input.type = 'file'; input.accept = 'image/*';
                        input.onchange = (e: any) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          if (!isImageFile(file)) { showError('Please select an image'); return; }
                          if (file.size > 5 * 1024 * 1024) { showError('Thumbnail must be less than 5MB'); return; }
                          setTextStoryThumbFile(file);
                          setTextStoryThumbPreview(URL.createObjectURL(file));
                        };
                        input.click();
                      }}>
                        <Upload className="h-4 w-4 mr-2" /> Upload Thumbnail
                      </Button>
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col sm:flex-row gap-2">
                <Button
                  onClick={() => {
                    if (textStoryPollMode) {
                      const ok = window.confirm('Post this poll story?');
                      if (!ok) return;
                    }
                    handlePostTextStory('post');
                  }}
                  disabled={isUploading}
                  className="w-full sm:flex-1"
                >
                  {isUploading ? 'Posting…' : (textStoryPollMode ? 'Post Poll Story' : 'Post Text Story')}
                </Button>
                <Button
                  onClick={() => {
                    setCurrentContentType('text-story');
                    openScheduleModal();
                  }}
                  variant="outline"
                  disabled={isUploading}
                  className="w-full sm:flex-1"
                >
                  <Calendar className="h-4 w-4 mr-2" />
                  Schedule
                </Button>
                <Button onClick={() => handlePostTextStory('draft')} disabled={isUploading || !textStoryContent.trim()} variant="secondary" className="w-full sm:flex-1">
                  Save as Draft
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Thought Creation */}
        <TabsContent value="thought" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Text className="h-5 w-5" />
                Share Your Thought
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                Express yourself with text and optional short video
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="thought-content">Your Thought</Label>
                <Textarea
                  id="thought-content"
                  placeholder="What's on your mind?"
                  value={thoughtContent}
                  onChange={(e) => setThoughtContent(e.target.value)}
                  className="mt-1 min-h-[120px]"
                />
                <Input
                  placeholder="Add hashtag (type word, press Enter)"
                  className="mt-1 h-8 text-xs"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const word = (e.currentTarget.value || '').trim().replace(/^#/, '');
                      if (word) setThoughtContent((prev) => (prev ? prev + ' ' : '') + '#' + word);
                      e.currentTarget.value = '';
                    }
                  }}
                />
              </div>

              {/* Optional Video Upload */}
              <div>
                <Label htmlFor="thought-video">Add Video or Photos (Optional)</Label>
                <p className="text-sm text-muted-foreground mb-2">
                  Enhance your thought with a short video clip, photo, or GIF to make it more engaging
                </p>
                <div className="mt-1">
                  {thoughtVideo ? (
                    <div className="flex items-center justify-between p-3 border rounded-lg gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <LocalMediaThumb file={thoughtVideo} />
                        <div className="min-w-0">
                          <p className="text-sm font-medium truncate max-w-[220px]" title={thoughtVideo.name}>{thoughtVideo.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {thoughtVideo.type.startsWith('image/') ? 'Photo' : 'Video'} • {(thoughtVideo.size / (1024 * 1024)).toFixed(1)} MB
                          </p>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveFile(0, 'thought')}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ) : (
                    <div className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-4 text-center">
                      <Video className="h-8 w-8 mx-auto mb-2 text-muted-foreground" />
                      <p className="text-sm text-muted-foreground mb-2">
                        Upload a short video, photo, or GIF
                      </p>
                      <Input
                        type="file"
                        accept="video/*,image/*,image/gif"
                        onChange={(e) => { const picked = e.target.files ? Array.from(e.target.files) : null; e.target.value = ''; void handleFileUpload(picked, 'thought'); }}
                        className="max-w-xs mx-auto"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Thought Thumbnail — separate section, like Live */}
              <div>
                <Label>Video Thumbnail (optional)</Label>
                <p className="text-xs text-muted-foreground mb-2">
                  Upload a separate thumbnail for thought videos. Used as the poster across feeds when you post.
                  A thumbnail requires its thought media — attach media first.
                </p>
                <div className="mt-1 flex items-center gap-4">
                  {thoughtThumbPreview ? (
                    <div className="flex items-center gap-2">
                      <div className="relative w-32 h-20 rounded-lg overflow-hidden border">
                        <img src={thoughtThumbPreview} alt="Thought thumbnail preview" className="w-full h-full object-cover" />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="absolute top-1 right-1 h-6 w-6 bg-black/50 hover:bg-black/70 text-white"
                          onClick={clearThoughtThumb}
                        >
                          <X className="h-3 w-3" />
                        </Button>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => openThumbAdjust('pending-thought', 'pending-thought', thoughtThumbPreview)}
                        className="flex items-center gap-1"
                        title="Crop and reposition this thumbnail"
                      >
                        <Crop className="h-4 w-4" />
                        Adjust
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!thoughtVideo || thoughtVideo.type.startsWith('image/')}
                        title={!thoughtVideo
                          ? 'Attach the thought photo/video first — a thumbnail needs its media'
                          : thoughtVideo.type.startsWith('image/')
                            ? 'Photos are their own preview — thumbnails apply to videos only'
                            : 'Upload a separate thumbnail'}
                        onClick={() => openPendingThumbPicker('pending-thought')}
                      >
                        <Upload className="h-4 w-4 mr-2" />
                        Upload Thumbnail
                      </Button>
                      <span className="text-xs text-muted-foreground">Recommended: 1280x720</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col sm:flex-row gap-2">
                <Button onClick={() => handlePostThought('post')} disabled={isUploading} className="w-full sm:flex-1">
                  {isUploading ? 'Posting…' : 'Post Thought'}
                </Button>
                <Button
                  onClick={() => {
                    setCurrentContentType('thought');
                    openScheduleModal();
                  }}
                  disabled={isUploading}
                  variant="outline"
                  className="w-full sm:flex-1"
                >
                  <Calendar className="h-4 w-4 mr-2" />
                  Schedule
                </Button>
                <Button
                  onClick={() => handlePostThought('draft')}
                  disabled={isUploading}
                  variant="secondary"
                  className="w-full sm:flex-1"
                >
                  Save as Draft
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>


        {/* Photo Upload */}
        <TabsContent value="photo" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ImageIcon className="h-5 w-5 text-blue-500" />
                Share Photos
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                Upload and share your favorite photos with your followers
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Photo Upload Area */}
              <div className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-8 text-center">
                <ImageIcon className="h-12 w-12 mx-auto mb-4 text-blue-500" />
                <p className="text-lg font-semibold mb-2">Upload Photos</p>
                <p className="text-sm text-muted-foreground mb-4">
                  Multiple photos supported
                </p>
                <Input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => { const picked = e.target.files ? Array.from(e.target.files) : null; e.target.value = ''; void handleFileUpload(picked, 'photo'); }}
                  className="max-w-xs mx-auto"
                />
              </div>

              {/* External background audio — Photos is one of only two
                  post types that support it. */}
              <div>
                <Label className="flex items-center gap-1.5">Background music (optional)</Label>
                <p className="mb-2 text-xs text-muted-foreground">
                  Add a track from a Moment or upload your own. It plays with this photo on Equyvo.
                </p>
                <ExternalAudioPicker
                  track={externalAudio}
                  onChange={setExternalAudio}
                  allowed={externalAudioAllowed('photo')}
                />
              </div>

              {/* Selected photos: file name + live preview before posting */}
              {photoFiles.length > 0 && (
                <div className="space-y-2">
                  <h4 className="font-semibold">Selected Photos ({photoFiles.length}):</h4>
                  {photoFiles.map((file, index) => (
                    <div key={`${file.name}-${file.size}-${index}`} className="flex items-center justify-between p-3 border rounded-lg gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <LocalMediaThumb file={file} />
                        <div className="min-w-0">
                          <p className="text-sm font-medium truncate max-w-[220px]" title={file.name}>{file.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {formatFileSize(file.size)} • Photo
                          </p>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveFile(index, 'photo')}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              {/* Photo Caption */}
              <div>
                <Label htmlFor="photo-caption">Add Caption</Label>
                <Textarea
                  id="photo-caption"
                  placeholder="Tell your photo story..."
                  value={photoCaption}
                  onChange={(e) => setPhotoCaption(e.target.value)}
                  className="mt-1"
                />
                <Input
                  placeholder="Add hashtag (type word, press Enter)"
                  className="mt-1 h-8 text-xs"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const word = (e.currentTarget.value || '').trim().replace(/^#/, '');
                      if (word) setPhotoCaption((prev) => (prev ? prev + ' ' : '') + '#' + word);
                      e.currentTarget.value = '';
                    }
                  }}
                />
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col sm:flex-row gap-2">
                <Button onClick={() => handlePostPhotos('post')} disabled={isUploading || photoFiles.length === 0} className="w-full sm:flex-1">
                  {isUploading ? 'Posting…' : 'Post Photos'}
                </Button>
                <Button
                  onClick={() => {
                    setCurrentContentType('photos');
                    openScheduleModal();
                  }}
                  disabled={isUploading}
                  variant="outline"
                  className="w-full sm:flex-1"
                >
                  <Calendar className="h-4 w-4 mr-2" />
                  Schedule
                </Button>
                <Button
                  onClick={() => handlePostPhotos('draft')}
                  disabled={isUploading || photoFiles.length === 0}
                  variant="secondary"
                  className="w-full sm:flex-1"
                >
                  Save as Draft
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Video Upload */}
        <TabsContent value="video" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Film className="h-5 w-5 text-green-500" />
                Share Videos
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                Upload longer videos for your followers to enjoy
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Video Upload Area */}
              <div className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-8 text-center">
                <Film className="h-12 w-12 mx-auto mb-4 text-green-500" />
                <p className="text-lg font-semibold mb-2">Upload Videos</p>
                <p className="text-sm text-muted-foreground mb-4">
                  Multiple videos supported
                </p>
                <Input
                  type="file"
                  accept="video/*"
                  multiple
                  onChange={(e) => { const picked = e.target.files ? Array.from(e.target.files) : null; e.target.value = ''; void handleFileUpload(picked, 'video'); }}
                  className="max-w-xs mx-auto"
                />
              </div>

              {/* Selected videos: file name + live preview before posting */}
              {videoFiles.length > 0 && (
                <div className="space-y-2">
                  <h4 className="font-semibold">Selected Videos ({videoFiles.length}):</h4>
                  {videoFiles.map((file, index) => (
                    <div key={`${file.name}-${file.size}-${index}`} className="flex items-center justify-between p-3 border rounded-lg gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <LocalMediaThumb file={file} className="h-14 w-20 rounded-lg object-cover border bg-black" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium truncate max-w-[220px]" title={file.name}>{file.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {formatFileSize(file.size)} • Video
                          </p>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveFile(index, 'video')}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              {/* Video Caption */}
              <div>
                <Label htmlFor="video-caption">Add Caption</Label>
                <Textarea
                  id="video-caption"
                  placeholder="Describe your video..."
                  value={videoCaption}
                  onChange={(e) => setVideoCaption(e.target.value)}
                  className="mt-1"
                />
                <Input
                  placeholder="Add hashtag (type word, press Enter)"
                  className="mt-1 h-8 text-xs"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const word = (e.currentTarget.value || '').trim().replace(/^#/, '');
                      if (word) setVideoCaption((prev) => (prev ? prev + ' ' : '') + '#' + word);
                      e.currentTarget.value = '';
                    }
                  }}
                />
              </div>

              {/* Video Thumbnail — separate section, like Live */}
              <div>
                <Label>Video Thumbnail (optional)</Label>
                <p className="text-xs text-muted-foreground mb-2">
                  Upload a separate thumbnail for your video. It is shown across feeds instead of the auto poster.
                  A thumbnail requires its video — select a video first.
                </p>
                <div className="mt-1 flex items-center gap-4">
                  {videoThumbPreview ? (
                    <div className="flex items-center gap-2">
                      <div className="relative w-32 h-20 rounded-lg overflow-hidden border">
                        <img src={videoThumbPreview} alt="Video thumbnail preview" className="w-full h-full object-cover" />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="absolute top-1 right-1 h-6 w-6 bg-black/50 hover:bg-black/70 text-white"
                          onClick={clearVideoThumb}
                        >
                          <X className="h-3 w-3" />
                        </Button>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => openThumbAdjust('pending-video', 'pending-video', videoThumbPreview)}
                        className="flex items-center gap-1"
                        title="Crop and reposition this thumbnail"
                      >
                        <Crop className="h-4 w-4" />
                        Adjust
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={videoFiles.length === 0}
                        title={videoFiles.length === 0 ? 'Select at least one video first — a thumbnail needs its video' : 'Upload a separate thumbnail'}
                        onClick={() => openPendingThumbPicker('pending-video')}
                      >
                        <Upload className="h-4 w-4 mr-2" />
                        Upload Thumbnail
                      </Button>
                      <span className="text-xs text-muted-foreground">Recommended: 1280x720</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col sm:flex-row gap-2">
                <Button onClick={() => handlePostVideos('post')} disabled={isUploading || videoFiles.length === 0} className="w-full sm:flex-1">
                  {isUploading ? 'Posting…' : 'Post Videos'}
                </Button>
                <Button
                  onClick={() => {
                    setCurrentContentType('videos');
                    openScheduleModal();
                  }}
                  disabled={isUploading}
                  variant="outline"
                  className="w-full sm:flex-1"
                >
                  <Calendar className="h-4 w-4 mr-2" />
                  Schedule
                </Button>
                <Button
                  onClick={() => handlePostVideos('draft')}
                  disabled={isUploading || videoFiles.length === 0}
                  variant="secondary"
                  className="w-full sm:flex-1"
                >
                  Save as Draft
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Live Stream */}
        <TabsContent value="live" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Zap className="h-5 w-5 text-red-500" />
                Start Live Stream
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                Go live and engage with your audience in real-time
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="live-title">Stream Title</Label>
                <Input
                  id="live-title"
                  placeholder="Give your stream a catchy title"
                  value={liveTitle}
                  onChange={(e) => setLiveTitle(e.target.value)}
                  className="mt-1"
                />
              </div>

              <div>
                <Label htmlFor="live-description">Description</Label>
                <Textarea
                  id="live-description"
                  placeholder="What's your stream about?"
                  value={liveDescription}
                  onChange={(e) => setLiveDescription(e.target.value)}
                  className="mt-1"
                />
                <Input
                  placeholder="Add hashtag (type word, press Enter)"
                  className="mt-1 h-8 text-xs"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const word = (e.currentTarget.value || '').trim().replace(/^#/, '');
                      if (word) setLiveDescription((prev) => (prev ? prev + ' ' : '') + '#' + word);
                      e.currentTarget.value = '';
                    }
                  }}
                />
              </div>

              <div>
                <Label>Stream Thumbnail</Label>
                <div className="mt-1 flex items-center gap-4">
                  {liveThumbnailPreview ? (
                    <div className="flex items-center gap-2">
                      <div className="relative w-32 h-20 rounded-lg overflow-hidden border">
                        <img src={liveThumbnailPreview} alt="Thumbnail preview" className="w-full h-full object-cover" />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="absolute top-1 right-1 h-6 w-6 bg-black/50 hover:bg-black/70 text-white"
                          onClick={() => { setLiveThumbnailFile(null); setLiveThumbnailPreview(''); }}
                        >
                          <X className="h-3 w-3" />
                        </Button>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={thumbBusy('live', 'live')}
                        onClick={() => openThumbAdjust('live', 'live', liveThumbnailPreview)}
                        className="flex items-center gap-1"
                        title="Crop and reposition this thumbnail"
                      >
                        <Crop className="h-4 w-4" />
                        Adjust
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!liveTitle.trim()}
                        title={!liveTitle.trim() ? 'Enter a stream title first — a thumbnail needs its stream' : 'Upload a stream thumbnail'}
                        onClick={() => openThumbUpload('live', 'live')}
                      >
                        <Upload className="h-4 w-4 mr-2" />
                        Upload Thumbnail
                      </Button>
                      <span className="text-xs text-muted-foreground">Recommended: 1280x720</span>
                    </div>
                  )}
                  <Input
                    id="live-thumbnail-upload"
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      if (!isImageFile(file)) {
                        showError('Please select an image file');
                        return;
                      }
                      if (file.size > 5 * 1024 * 1024) {
                        showError('Thumbnail must be less than 5MB');
                        return;
                      }
                      const spec = THUMB_SPEC.live;
                      const reader = new FileReader();
                      reader.onload = () => {
                        try {
                          const src = typeof reader.result === 'string' ? reader.result : '';
                          if (!src) throw new Error('Failed to read image');
                          setThumbCrop({
                            src,
                            aspect: (spec && spec.aspect) || 16 / 9,
                            outW: (spec && spec.outW) || 1280,
                            outH: (spec && spec.outH) || 720,
                            title: `Crop ${(spec && spec.label) || 'stream thumbnail'}`,
                            target: { kind: 'live', id: 'live' },
                          });
                        } catch {
                          showError('Could not process thumbnail image. Please try another one.');
                        }
                      };
                      reader.onerror = () => {
                        showError('Failed to read thumbnail file. Please try another one.');
                      };
                      reader.readAsDataURL(file);
                    }}
                  />
                </div>
              </div>

              <div className="bg-muted/50 rounded-lg p-4">
                <h4 className="font-semibold mb-2">Before you go live:</h4>
                <ul className="text-sm text-muted-foreground space-y-1">
                  <li>• Make sure you have a stable internet connection</li>
                  <li>• Find a quiet, well-lit space</li>
                  <li>• Test your camera and microphone</li>
                  <li>• Prepare topics to discuss</li>
                </ul>
              </div>

              {isRecording && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="w-3 h-3 bg-red-500 rounded-full animate-pulse"></div>
                    <span className="font-semibold text-red-700">Recording in Progress</span>
                    <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-background px-2 py-0.5 text-xs text-foreground">
                      {liveSource === 'screen' ? <ScreenShare className="h-3 w-3" /> : <Camera className="h-3 w-3" />}
                      {liveSource === 'screen' ? 'Screen share' : 'Camera'}
                    </span>
                  </div>
                  {/* Live local monitor: exactly what the recorder is receiving.
                      Native screen capture writes to a device file instead of a
                      WebView stream, so it shows a consent/status card. */}
                  {liveNativeScreen ? (
                    <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-lg border border-red-300 bg-black/90 p-4 text-center text-white">
                      <ScreenShare className="h-8 w-8 text-red-400" />
                      <p className="text-sm font-medium">Screen recording is running</p>
                      <p className="text-xs text-white/70">
                        Your device is recording only what you selected in the system share picker. Tap "End Live Stream" here to publish the replay.
                      </p>
                    </div>
                  ) : (
                    <video
                      ref={liveVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className="w-full aspect-video rounded-lg bg-black object-contain"
                    />
                  )}
                  <p className="text-sm text-red-600">
                    Your {liveSource === 'screen' ? 'shared screen' : 'live stream'} is being recorded and uploaded securely as you go. Click "End Live Stream" to stop and save the replay.
                  </p>
                </div>
              )}

              {!isRecording ? (
                <div className="flex flex-col sm:flex-row gap-2">
                  <Button onClick={() => handlePostLive('post')} disabled={isUploading} className="w-full sm:flex-1 bg-red-500 hover:bg-red-600">
                    <Zap className="h-4 w-4 mr-2" />
                    {isUploading ? 'Preparing capture…' : 'Go Live Now'}
                  </Button>
                  <Button
                    onClick={() => {
                      setCurrentContentType('live');
                      openScheduleModal();
                    }}
                    disabled={isUploading}
                    variant="outline"
                    className="w-full sm:flex-1"
                  >
                    <Calendar className="h-4 w-4 mr-2" />
                    Schedule
                  </Button>
                  <Button
                    onClick={() => handlePostLive('draft')}
                    disabled={isUploading}
                    variant="secondary"
                    className="w-full sm:flex-1"
                  >
                    Save Draft
                  </Button>
                </div>
              ) : (
                <Button onClick={handleEndLive} className="w-full bg-gray-800 hover:bg-gray-900">
                  <Square className="h-4 w-4 mr-2" />
                  End Live Stream
                </Button>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Moments Upload */}
        <TabsContent value="moment" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Video className="h-5 w-5 text-orange-500" />
                Create Moments
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                Share short moments — photos or video clips
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="moment-content">Caption</Label>
                <Textarea
                  id="moment-content"
                  placeholder="What's happening?"
                  value={momentContent}
                  onChange={(e) => setMomentContent(e.target.value)}
                  className="mt-1"
                />
                <Input
                  placeholder="Add hashtag (type word, press Enter)"
                  className="mt-1 h-8 text-xs"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const word = (e.currentTarget.value || '').trim().replace(/^#/, '');
                      if (word) setMomentContent((prev) => (prev ? prev + ' ' : '') + '#' + word);
                      e.currentTarget.value = '';
                    }
                  }}
                />
              </div>
              <div className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-8 text-center">
                <Upload className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-lg font-semibold mb-2">Upload a Moment Video</p>
                <p className="text-sm text-muted-foreground mb-4">
                  Videos only (photos belong in the Photos tab)
                </p>
                <Input
                  type="file"
                  accept="video/*"
                  multiple
                  onChange={(e) => { const picked = e.target.files ? Array.from(e.target.files) : null; e.target.value = ''; void handleFileUpload(picked, 'moment'); }}
                  className="max-w-xs mx-auto"
                />
              </div>

              {/* External background audio — Moments is one of only two
                  post types that support it. */}
              <div>
                <Label className="flex items-center gap-1.5">Background music (optional)</Label>
                <p className="mb-2 text-xs text-muted-foreground">
                  Use the audio from another Moment, or upload your own. It plays behind this moment.
                </p>
                <ExternalAudioPicker
                  track={externalAudio}
                  onChange={setExternalAudio}
                  allowed={externalAudioAllowed('moment')}
                />
              </div>

              {momentFiles.length > 0 && (
                <div className="space-y-2">
                  <h4 className="font-semibold">Selected Files ({momentFiles.length}):</h4>
                  {momentFiles.map((file, index) => (
                    <div key={`${file.name}-${file.size}-${index}`} className="flex items-center justify-between p-3 border rounded-lg gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <LocalMediaThumb file={file} className="h-16 w-12 rounded-lg object-cover border bg-black" />
                        <div className="min-w-0">
                          <p className="font-medium truncate max-w-[200px]" title={file.name}>{file.name}</p>
                          <p className="text-sm text-muted-foreground">
                            {(file.size / (1024 * 1024)).toFixed(1)} MB • {isImageFile(file) ? 'Photo' : 'Video'}
                          </p>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => handleRemoveFile(index, 'moment')}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              {/* Moment Cover — separate thumbnail section, like Live */}
              <div>
                <Label>Moment Cover (optional)</Label>
                <p className="text-xs text-muted-foreground mb-2">
                  Upload a separate cover for video moments. Photo moments use the photo itself unless you override it here.
                  A cover requires its moment media — select media first.
                </p>
                <div className="mt-1 flex items-center gap-4">
                  {momentThumbPreview ? (
                    <div className="flex items-center gap-2">
                      <div className="relative w-20 h-32 rounded-lg overflow-hidden border">
                        <img src={momentThumbPreview} alt="Moment cover preview" className="w-full h-full object-cover" />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="absolute top-1 right-1 h-6 w-6 bg-black/50 hover:bg-black/70 text-white"
                          onClick={clearMomentThumb}
                        >
                          <X className="h-3 w-3" />
                        </Button>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => openThumbAdjust('pending-moment', 'pending-moment', momentThumbPreview)}
                        className="flex items-center gap-1"
                        title="Crop and reposition this cover"
                      >
                        <Crop className="h-4 w-4" />
                        Adjust
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={momentFiles.length === 0}
                        title={momentFiles.length === 0 ? 'Select moment media first — a cover needs its media' : 'Upload a separate cover'}
                        onClick={() => openPendingThumbPicker('pending-moment')}
                      >
                        <Upload className="h-4 w-4 mr-2" />
                        Upload Cover
                      </Button>
                      <span className="text-xs text-muted-foreground">Recommended: 720x1280</span>
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <Button onClick={() => handlePostMoment('post')} disabled={isUploading || momentFiles.length === 0} className="w-full sm:flex-1">
                  {isUploading ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Uploading...
                    </>
                  ) : (
                    'Post Moments'
                  )}
                </Button>
                <Button
                  onClick={() => {
                    setCurrentContentType('moments');
                    openScheduleModal();
                  }}
                  variant="outline"
                  className="w-full sm:flex-1"
                  disabled={isUploading || momentFiles.length === 0}
                >
                  <Calendar className="h-4 w-4 mr-2" />
                  Schedule
                </Button>
                <Button
                  onClick={() => handlePostMoment('draft')}
                  variant="secondary"
                  className="w-full sm:flex-1"
                  disabled={isUploading || momentFiles.length === 0}
                >
                  Save Draft
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Camera capture — full screen camera UI */}
        <TabsContent value="camera" className="fixed inset-0 z-[200] bg-black m-0 p-0">
          <div className="relative h-[100dvh] w-screen bg-black">
            <video
              ref={cameraVideoRef}
              muted
              playsInline
              autoPlay
              className="absolute inset-0 h-full w-full object-cover"
              style={{ transform: cameraFacing === 'user' ? 'scaleX(-1)' : undefined }}
            />
            {!cameraReady && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center text-sm text-white/80 p-6">
                {cameraError ? (
                  <>
                    <AlertTriangle className="h-8 w-8" />
                    <p>{cameraError}</p>
                    <Button size="sm" variant="secondary" onClick={() => void startCamera()}>
                      Try again
                    </Button>
                  </>
                ) : (
                  <>
                    <Loader2 className="h-8 w-8 animate-spin" />
                    <p>Starting camera… If this is the first time, allow camera access.</p>
                  </>
                )}
              </div>
            )}
            <Button
              size="icon"
              variant="ghost"
              onClick={() => setActiveTab('photo')}
              className="absolute left-4 top-[max(2.5rem,calc(var(--native-safe-top,0px)+0.5rem),calc(env(safe-area-inset-top,0px)+0.5rem))] h-10 w-10 rounded-full bg-black/60 text-white hover:bg-black/80"
              title="Close camera"
            >
              <X className="h-6 w-6" />
            </Button>
            {cameraTorchSupported && (
              <Button
                size="icon"
                variant="ghost"
                onClick={() => void toggleCameraTorch()}
                className={`absolute right-4 top-[max(2.5rem,calc(var(--native-safe-top,0px)+0.5rem),calc(env(safe-area-inset-top,0px)+0.5rem))] h-10 w-10 rounded-full ${cameraTorch ? 'bg-amber-400/30 text-amber-300' : 'bg-black/60 text-white hover:bg-black/80'}`}
                title={cameraTorch ? 'Flash on' : 'Flash off'}
              >
                <Zap className="h-6 w-6" />
              </Button>
            )}
            {isCapturing && (
              <div className="absolute top-4 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full bg-red-600/90 px-3 py-1 text-xs font-semibold text-white">
                <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
                REC {fileVideoFormatSecs(cameraRecordSecs)}
                {cameraMusicOnly && (
                  <span className="ml-1 border-l border-white/40 pl-2 text-[10px] font-medium text-emerald-200">
                    MIC OFF · MUSIC ONLY
                  </span>
                )}
              </div>
            )}

            <div className="absolute bottom-0 left-0 right-0 pb-[max(env(safe-area-inset-bottom),1rem)] bg-gradient-to-t from-black/90 via-black/40 to-transparent pt-10 px-4 pointer-events-none">
              <div className="flex items-center justify-center mb-6 pointer-events-auto">
                <Select value={cameraDest} onValueChange={(v) => setCameraDest(v as 'story' | 'photo' | 'video' | 'moment' | 'thought')}>
                  <SelectTrigger className="w-auto bg-black/60 text-white border-white/40 rounded-full px-4">
                    <SelectValue placeholder="Send to" />
                  </SelectTrigger>
                  <SelectContent position="popper" side="top" align="center" sideOffset={8} className="z-[100000] bg-black/90 text-white border-white/30">
                    <SelectItem value="story" className="text-white focus:bg-white/20 focus:text-white">Story</SelectItem>
                    <SelectItem value="photo" className="text-white focus:bg-white/20 focus:text-white">Photos</SelectItem>
                    <SelectItem value="video" className="text-white focus:bg-white/20 focus:text-white">Videos</SelectItem>
                    <SelectItem value="moment" className="text-white focus:bg-white/20 focus:text-white">Moments</SelectItem>
                    <SelectItem value="thought" className="text-white focus:bg-white/20 focus:text-white">Thoughts</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {externalAudioAllowed('camera') && (
                <div className="mb-4 flex justify-center pointer-events-auto">
                  <div className="w-full max-w-xs">
                    <ExternalAudioPicker
                      track={externalAudio}
                      onChange={setExternalAudio}
                      compact
                      allowed
                    />
                  </div>
                </div>
              )}
              <div className="flex items-center justify-center gap-8 pb-2 pointer-events-auto">
                <Button
                  onClick={flipCamera}
                  disabled={isCapturing}
                  size="icon"
                  variant="ghost"
                  className="h-12 w-12 rounded-full bg-black/60 text-white hover:bg-black/80"
                >
                  <SwitchCamera className="h-6 w-6" />
                </Button>
                <button
                  onClick={() => void handleCameraCapture()}
                  disabled={!cameraReady || isCapturing || isUploading}
                  className="relative h-20 w-20 rounded-full border-4 border-white flex items-center justify-center disabled:opacity-50"
                >
                  <div className="h-16 w-16 rounded-full bg-white"></div>
                </button>
                <Button
                  onClick={() => void handleCameraRecordToggle()}
                  disabled={!cameraReady || isUploading}
                  size="icon"
                  variant="ghost"
                  className={`h-12 w-12 rounded-full ${isCapturing ? 'bg-red-600 text-white' : 'bg-black/60 text-white hover:bg-black/80'}`}
                >
                  {isCapturing ? <Square className="h-5 w-5" /> : <Video className="h-6 w-6" />}
                </Button>
              </div>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {/* Scheduled Posts Section */}
      {scheduledPosts.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Calendar className="h-5 w-5" />
              Scheduled Posts ({scheduledPosts.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {scheduledPosts.map((post) => (
                <div key={post.id} className="flex items-center justify-between p-3 border rounded-lg">
                  <div className="flex items-center gap-3">
                    <div className={`w-3 h-3 rounded-full ${post.status === 'scheduled' ? 'bg-blue-500' :
                        post.status === 'posted' ? 'bg-green-500' : 'bg-red-500'
                      }`} />
                    <div>
                      <p className="text-sm font-medium capitalize">{post.type}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatScheduledTime(post.scheduledTime)}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-2">
                    <span className={`text-xs px-2 py-1 rounded ${post.status === 'scheduled' ? 'bg-blue-100 text-blue-700' :
                        post.status === 'posted' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
                      }`}>
                      {post.status}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDeleteScheduledPost(post.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Drafts Section */}
      {draftPosts.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileVideo className="h-5 w-5" />
              Drafts ({draftPosts.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {draftPosts.map((draft) => (
                <div key={draft.id} className="flex items-center justify-between p-3 border rounded-lg">
                  <div className="flex items-center gap-3">
                    <div className="w-3 h-3 rounded-full bg-gray-500" />
                    <div>
                      <p className="text-sm font-medium capitalize">{draft.type} draft</p>
                      <p className="text-xs text-muted-foreground">
                        Created {formatScheduledTime(draft.createdAt)}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleEditDraftPost(draft)}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDeleteDraftPost(draft.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Upload Loading Overlay */}
      {!liveBusy && isUploading && uploadProgress && uploadProgress.phase !== 'done' && (
        <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[99999] pointer-events-none">
          <Card className="p-4 text-center max-w-sm mx-4 shadow-2xl pointer-events-auto">
            <Loader2 className="h-6 w-6 animate-spin mx-auto mb-2 text-primary" />
            <p className="text-sm font-semibold">Uploading your media...</p>
            <p className="text-xs text-muted-foreground mt-1">This may take a moment depending on file size</p>
          </Card>
        </div>
      )}

      {/* Shared thumbnail picker + cropper for all media kinds */}
      <input
        id="custom-thumb-upload"
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={handleCustomThumbPicked}
      />
      {thumbCrop && (
        <MediaCropper
          imageSrc={thumbCrop.src}
          aspect={thumbCrop.aspect || 16 / 9}
          output={[thumbCrop.outW || 1280, thumbCrop.outH || 720]}
          title={thumbCrop.title || 'Adjust thumbnail'}
          onCancel={() => setThumbCrop(null)}
          onCropComplete={handleThumbCropComplete}
        />
      )}

      {/* ── Equyvo Live Studio: full-screen, minimal, professional ──────────
          Android itself must show the screen-capture consent prompt before
          any recording (a platform security rule, not another app). Our own
          studio UI is what the user sees around it, and it hides completely
          once recording starts so no Equyvo control appears in the video. */}
      {liveSourceDialogOpen && (
        <div className="fixed inset-0 z-[110] flex flex-col bg-gradient-to-b from-[#0a0a0f] to-black text-white">
          <div className="eq-safe-top flex items-center gap-3 border-b border-white/10 px-5 pb-4">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-red-500/15">
              <Zap className="h-5 w-5 text-red-500" />
            </span>
            <div className="min-w-0">
              <p className="font-semibold leading-tight">Equyvo Live Studio</p>
              <p className="truncate text-xs text-white/50">{liveTitle || 'Untitled live stream'}</p>
            </div>
            <button
              type="button"
              aria-label="Close live studio"
              onClick={() => setLiveSourceDialogOpen(false)}
              className="ml-auto rounded-full p-2 text-white/70 hover:bg-white/10 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-6">
            {liveStudioStage === 'choose' && (
              <div className="mx-auto grid w-full max-w-4xl gap-4 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setLiveStudioStage('camera')}
                  className="flex min-h-[220px] flex-col items-center justify-center gap-4 rounded-3xl border border-white/10 bg-white/5 p-8 text-center transition hover:border-red-500/60 hover:bg-red-500/10"
                >
                  <span className="flex h-16 w-16 items-center justify-center rounded-full bg-red-500/15">
                    <Camera className="h-8 w-8 text-red-400" />
                  </span>
                  <span className="text-xl font-semibold">Camera &amp; microphone</span>
                  <span className="max-w-xs text-sm text-white/55">
                    Go live with your camera and voice in a full-screen studio.
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setLiveStudioStage('screen')}
                  className="flex min-h-[220px] flex-col items-center justify-center gap-4 rounded-3xl border border-white/10 bg-white/5 p-8 text-center transition hover:border-blue-500/60 hover:bg-blue-500/10"
                >
                  <span className="flex h-16 w-16 items-center justify-center rounded-full bg-blue-500/15">
                    <MonitorUp className="h-8 w-8 text-blue-400" />
                  </span>
                  <span className="text-xl font-semibold">Screen recording</span>
                  <span className="max-w-xs text-sm text-white/55">
                    Record one app window or your entire device. Equyvo stays out of the video while you control the live stream.
                  </span>
                </button>
              </div>
            )}

            {liveStudioStage === 'camera' && (
              <div className="mx-auto w-full max-w-3xl space-y-5">
                <div className="relative aspect-video w-full overflow-hidden rounded-3xl border border-white/10 bg-black">
                  <video
                    ref={livePreviewVideoRef}
                    autoPlay
                    muted
                    playsInline
                    className="absolute inset-0 h-full w-full object-cover"
                    style={{ transform: liveFacing === 'user' ? 'scaleX(-1)' : undefined }}
                  />
                  {!livePreviewReady && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-white/60">
                      {livePreviewError ? (
                        <>
                          <AlertTriangle className="h-7 w-7" />
                          <p className="max-w-xs px-6 text-center">{livePreviewError}</p>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setLiveFacing((v) => (v === 'user' ? 'environment' : 'user'))}
                          >
                            Try again
                          </Button>
                        </>
                      ) : (
                        <>
                          <Loader2 className="h-7 w-7 animate-spin" />
                          <p>Starting camera preview…</p>
                        </>
                      )}
                    </div>
                  )}
                  <span className="absolute left-3 top-3 rounded-full bg-black/60 px-3 py-1 text-xs text-white/80 backdrop-blur">
                    {liveFacing === 'user' ? 'Front camera' : 'Back camera'}
                  </span>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => setLiveFacing((v) => (v === 'user' ? 'environment' : 'user'))}
                    title="Flip camera"
                    className="absolute bottom-3 right-3 h-11 w-11 rounded-full bg-black/60 text-white hover:bg-black/80"
                  >
                    <SwitchCamera className="h-5 w-5" />
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setLiveDualCamera(false)}
                    className={`rounded-2xl border p-3 text-left text-sm transition ${
                      !liveDualCamera ? 'border-red-400 bg-red-500/15 ring-2 ring-red-400/30' : 'border-white/10 bg-white/5'
                    }`}
                  >
                    <span className="flex items-center gap-2 font-semibold text-white"><Camera className="h-4 w-4" /> One camera</span>
                    <span className="mt-1 block text-xs text-white/55">Full-screen front or back camera.</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLiveDualCamera(true)}
                    className={`rounded-2xl border p-3 text-left text-sm transition ${
                      liveDualCamera ? 'border-blue-400 bg-blue-500/15 ring-2 ring-blue-400/30' : 'border-white/10 bg-white/5'
                    }`}
                  >
                    <span className="flex items-center gap-2 font-semibold text-white"><SwitchCamera className="h-4 w-4" /> Both cameras</span>
                    <span className="mt-1 block text-xs text-white/55">Vlog view: your second camera appears in a small corner window you can tap to swap.</span>
                  </button>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/5 p-4 text-sm leading-relaxed text-white/60">
                  The full-screen studio opens the instant you tap start. You can flip between front/back during the live, turn both cameras on or off, and tap the small corner window to swap which camera is full-screen. Viewer comments pop up over the video — there is no “send to story/photo” menu because you are already live.
                </div>
                <Button
                  onClick={() => { setLiveSourceDialogOpen(false); void handleStartLive('camera'); }}
                  className="h-14 w-full rounded-2xl bg-red-500 text-base font-semibold hover:bg-red-600"
                >
                  <Zap className="h-5 w-5 mr-2" /> Start camera live
                </Button>
                <Button variant="ghost" onClick={() => setLiveStudioStage('choose')} className="w-full text-white/60">
                  Back
                </Button>
              </div>
            )}

            {liveStudioStage === 'screen' && (
              <div className="mx-auto w-full max-w-3xl space-y-5">
                <div className="flex flex-col items-start gap-2 rounded-3xl border border-blue-400/30 bg-blue-500/5 p-6">
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-blue-500/20">
                    <ScreenShare className="h-7 w-7 text-blue-300" />
                  </span>
                  <span className="text-xl font-semibold">Choose what to record</span>
                  <span className="text-sm leading-relaxed text-white/60">
                    Your Equyvo controls stay clearly visible on your device, but they are excluded from the recorded video — viewers never see this studio UI.
                  </span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setLiveCaptureScope('app')}
                    className={`flex min-h-[170px] flex-col items-start gap-3 rounded-2xl border p-5 text-left transition ${
                      liveCaptureScope === 'app'
                        ? 'border-blue-400 bg-blue-500/15 ring-2 ring-blue-400/30'
                        : 'border-white/10 bg-white/5 hover:border-blue-400/50'
                    }`}
                  >
                    <span className="flex h-12 w-12 items-center justify-center rounded-full bg-blue-500/15">
                      <Camera className="h-6 w-6 text-blue-300" />
                    </span>
                    <span className="text-base font-semibold">One app window</span>
                    <span className="text-xs leading-relaxed text-white/55">
                      Record only the app you pick in the system picker. Best for games, tutorials or streaming another app — Equyvo never enters the video.
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLiveCaptureScope('screen')}
                    className={`flex min-h-[170px] flex-col items-start gap-3 rounded-2xl border p-5 text-left transition ${
                      liveCaptureScope === 'screen'
                        ? 'border-blue-400 bg-blue-500/15 ring-2 ring-blue-400/30'
                        : 'border-white/10 bg-white/5 hover:border-blue-400/50'
                    }`}
                  >
                    <span className="flex h-12 w-12 items-center justify-center rounded-full bg-blue-500/15">
                      <MonitorUp className="h-6 w-6 text-blue-300" />
                    </span>
                    <span className="text-base font-semibold">Entire device screen</span>
                    <span className="text-xs leading-relaxed text-white/55">
                      Record the whole screen. Equyvo stays visible to you but is transparent in your saved recording.
                    </span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLiveScreenPip((on) => {
                      const next = !on;
                      // On Android the camera window can stay visible even
                      // after leaving Equyvo. Ask once, here, before the live
                      // starts so nothing interrupts the broadcast.
                      if (next && isNativeScreenRecorderAvailable()) {
                        const bridge = liveNativeBridge();
                        if (bridge && !bridge.canFloat?.()) {
                          showError('Allow “Display over other apps” on the next screen to keep your camera visible while you stream.');
                          try { bridge.requestFloatPermission?.(); } catch { /* ignore */ }
                        }
                      }
                      return next;
                    });
                  }}
                  className={`flex w-full items-center gap-4 rounded-2xl border p-5 text-left transition ${
                    liveScreenPip
                      ? 'border-red-400 bg-red-500/10 ring-2 ring-red-400/30'
                      : 'border-white/10 bg-white/5 hover:border-red-400/50'
                  }`}
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-red-500/15">
                    <Camera className="h-5 w-5 text-red-300" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-white">Show my camera too</span>
                    <span className="mt-1 block text-xs leading-relaxed text-white/55">
                      Add your camera beside the shared screen so viewers can see you while you stream. Your microphone comes along automatically. On phones and tablets this appears where screen sharing from the browser is supported.
                    </span>
                  </span>
                  <span
                    className={`relative h-6 w-11 shrink-0 rounded-full transition ${liveScreenPip ? 'bg-red-500' : 'bg-white/20'}`}
                    aria-hidden="true"
                  >
                    <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${liveScreenPip ? 'left-[22px]' : 'left-0.5'}`} />
                  </span>
                </button>
                <div className="rounded-2xl border border-white/10 bg-white/5 p-4 text-sm leading-relaxed text-white/60">
                  On Android/iOS the OS consent dialog appears next — pick a single app or “Entire screen” there to match your choice. On desktop web, select any tab/window other than this Equyvo tab so our controls never enter the video. Stop anytime from the red button or the system recording notification.
                </div>
                <Button
                  onClick={() => { setLiveSourceDialogOpen(false); void handleStartLive('screen', liveCaptureScope); }}
                  className="h-14 w-full rounded-2xl bg-blue-500 text-base font-semibold hover:bg-blue-600"
                >
                  <ScreenShare className="h-5 w-5 mr-2" /> Start screen live
                </Button>
                <Button variant="ghost" onClick={() => setLiveStudioStage('choose')} className="w-full text-white/60">
                  Back
                </Button>
              </div>
            )}

          </div>
        </div>
      )}

      {/* Schedule Modal */}
      {showScheduleModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <Card className="w-full max-w-md">
            <CardHeader>
              <CardTitle>Schedule Post</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="schedule-date">Date and Time</Label>
                <Input
                  type="datetime-local"
                  id="schedule-date"
                  value={scheduleDateTime}
                  onChange={(e) => setScheduleDateTime(e.target.value)}
                  className="mt-1"
                  min={new Date(Date.now() + 60000).toISOString().slice(0, 16)} // Minimum 1 minute from now
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <Button
                  onClick={() => {
                    switch (currentContentType) {
                      case 'story':
                        handlePostStory('schedule');
                        break;
                      case 'text-story':
                        handlePostTextStory('schedule');
                        break;
                      case 'thought':
                        handlePostThought('schedule');
                        break;
                      case 'photos':
                        handlePostPhotos('schedule');
                        break;
                      case 'videos':
                        handlePostVideos('schedule');
                        break;
                      case 'moments':
                        handlePostMoment('schedule');
                        break;
                      case 'live':
                        handlePostLive('schedule');
                        break;
                    }
                  }}
                  className="w-full sm:flex-1"
                  disabled={!scheduleDateTime || isUploading}
                >
                  Confirm Schedule
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setShowScheduleModal(false);
                    setScheduleDateTime('');
                    setCurrentContentType('');
                  }}
                  className="w-full sm:flex-1"
                >
                  Cancel
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Content-safety warning: only files the safety check flags are held
          back. Clean files in the same selection continue normally. */}
      <Dialog open={!!safetyWarn} onOpenChange={(open) => { if (!open) setSafetyWarn(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Some content needs attention
            </DialogTitle>
            <DialogDescription>
              Our safety and duplicate check held back {(safetyWarn?.length || 0) > 1 ? `${safetyWarn?.length} files` : 'this file'} before upload. Other files of the same type with different content are still allowed; only exact copies of a file are blocked. Any clean files you selected can still be posted.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              {safetyWarn?.map((w, i) => (
                <p key={i} className="break-all">
                  <span className="font-medium">{w.name}</span>
                  {w.message ? ` — ${w.message}` : ' — flagged as unsafe (adult/18+, violent, exploitative, or otherwise prohibited).'}
                </p>
              ))}
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Equyvo prohibits sexual content (18+), sexual content involving minors, violence and gore, self-harm promotion, hate speech, threats, scams and illegal activity — in posts, captions, thumbnails, profile media and live streams. Uploads are screened on pick and checked again before publish; anything flagged is blocked or quarantined.
            </p>
            {safetyChecking && (
              <p className="text-xs flex items-center gap-1.5 text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" /> Screening your next file…
              </p>
            )}
          </div>
          <DialogFooter>
            <Button onClick={() => setSafetyWarn(null)} className="w-full sm:w-auto">
              Got it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Quiet in-progress pill while pick screening runs (large videos may
          take a second to sample frames). */}
      {safetyChecking && !safetyWarn && (
        <div className="fixed bottom-24 right-4 z-50 flex items-center gap-2 rounded-full border bg-background/90 px-3 py-2 text-xs shadow-lg backdrop-blur">
          <ShieldCheck className="h-4 w-4 text-emerald-500" />
          <span>Safety check running…</span>
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        </div>
      )}

      {/* The ONE live pill. When the studio is minimized it floats above the
          whole app (fixed + safe-area inset), so the user can keep using
          Equyvo while the broadcast continues. Tap to re-open the studio. */}
      {isRecording && (liveSource === 'camera' || liveSource === 'screen') && liveStudioMinimized && (
        <button
          type="button"
          onClick={expandLiveStudio}
          aria-label="Expand live studio"
          title="Expand live studio"
          className="fixed bottom-[max(env(safe-area-inset-bottom),1.25rem)] right-4 z-[9999] inline-flex items-center gap-2 rounded-full bg-red-600 px-4 py-2.5 text-xs font-semibold text-white shadow-2xl ring-2 ring-white/25 active:scale-95"
        >
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-white" />
          LIVE {fileVideoFormatSecs(liveElapsed)} <Maximize2 className="h-4 w-4" />
        </button>
      )}
    </div>
  );
};

export default CreatePage;


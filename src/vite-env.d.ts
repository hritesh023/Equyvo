/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 'amazon' for the Amazon Appstore bundle; unset everywhere else. */
  readonly VITE_STORE_CHANNEL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

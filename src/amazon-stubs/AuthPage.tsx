import React from 'react';
import { Navigate } from 'react-router-dom';

// Amazon Appstore build stub: auth pages do not exist in the completely-free
// Amazon build (no login/sign-up). Direct visits land on the app home.
const AuthPage: React.FC<any> = () => <Navigate to="/app/home" replace />;
export default AuthPage;

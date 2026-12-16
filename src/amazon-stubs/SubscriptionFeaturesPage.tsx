import React from 'react';
import { Navigate } from 'react-router-dom';

// Amazon Appstore build stub: no paid-features page exists in the free build.
const SubscriptionFeaturesPage: React.FC<any> = () => <Navigate to="/app/home" replace />;
export default SubscriptionFeaturesPage;

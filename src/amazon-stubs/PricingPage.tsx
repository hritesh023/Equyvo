import React from 'react';
import { Navigate } from 'react-router-dom';

// Amazon Appstore build stub: no pricing/plans page exists in the free build.
const PricingPage: React.FC<any> = () => <Navigate to="/app/home" replace />;
export default PricingPage;

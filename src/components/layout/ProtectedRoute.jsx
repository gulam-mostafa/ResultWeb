import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';

/**
 * ProtectedRoute — route-level role gate.
 *
 * @param {string[]} [allowedRoles] roles permitted to view the route; omit for "any signed-in user"
 */
export default function ProtectedRoute({ allowedRoles, allowPlatformAdmin = false, children }) {
  const { isAuthenticated, role, user, isPlatformAdmin } = useAuth();
  // প্ল্যাটফর্ম মালিক (platformAdmins ফ্ল্যাগ) স্কুল-অ্যাডমিন অ্যাকাউন্ট দিয়েই
  // লগইন করেন — মালিকের পেজগুলোতে role/pending গেট তাঁকে আটকাবে না।
  const ownerBypass = Boolean(allowPlatformAdmin && isPlatformAdmin);
  const location = useLocation();

  if (!isAuthenticated) {
    return <Navigate to="/" replace state={{ from: location.pathname }} />;
  }

  if (!ownerBypass && role === 'school_admin' && user?.status !== 'approved' && location.pathname !== '/pending-approval') {
    return <Navigate to="/pending-approval" replace />;
  }

  if (!ownerBypass && Array.isArray(allowedRoles) && allowedRoles.length > 0 && !allowedRoles.includes(role)) {
    // Send the user to a route they can actually use instead of a dead end.
    const fallback = role === 'student' ? '/my-result' : '/dashboard';
    return <Navigate to={fallback} replace />;
  }

  return children;
}

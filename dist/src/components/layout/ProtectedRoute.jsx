import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';

/**
 * ProtectedRoute — route-level role gate.
 *
 * @param {string[]} [allowedRoles] roles permitted to view the route; omit for "any signed-in user"
 */
export default function ProtectedRoute({ allowedRoles, allowPlatformAdmin = false, children }) {
  const { isAuthenticated, role, user, isPlatformAdmin, isOwnerViewing } = useAuth();
  // সুপার অ্যাডমিন (platformAdmins ফ্ল্যাগ বা super_admin role) ও সুপার
  // কো-অ্যাডমিন (platformCoAdmins ফ্ল্যাগ) — দুজনেই isPlatformAdmin
  // উপনামে ধরা পড়েন এবং স্কুল-অ্যাডমিন অ্যাকাউন্ট দিয়েই লগইন করেন;
  // তাঁদের পেজগুলোতে role/pending গেট আটকাবে না। অন্য বিদ্যালয়ে
  // ঢুকলে (isOwnerViewing) কার্যকর ব্যবহারকারী ওই বিদ্যালয়ের
  // অনুমোদিত অ্যাডমিন — সব স্কুল-পেজই খুলবে।
  const ownerBypass = Boolean(allowPlatformAdmin && isPlatformAdmin);
  const location = useLocation();

  // অন্য বিদ্যালয়ে ঢুকে থাকা অবস্থায় নিজের প্রোফাইল খুললে ওই স্কুলে
  // তাঁর শিক্ষক-রেকর্ড তৈরি হয়ে যেতে পারে — আগে বের হতে হবে।
  if (isOwnerViewing && location.pathname === '/my-profile') {
    return <Navigate to="/dashboard" replace />;
  }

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

import { UserRound } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { Card, EmptyState } from '../components/ui/Primitives.jsx';
import TeacherDetailPage from './TeacherDetailPage.jsx';

/**
 * আমার প্রোফাইল — সাইডবার থেকে নিজের বিস্তারিত।
 *
 * শিক্ষক ম্যানেজমেন্টের নামে ক্লিক করলে যে পাতা আসে, এটা তারই নিজের
 * সংস্করণ: প্রোফাইল, দায়িত্ব, রেজাল্ট এন্ট্রি, বাড়ির কাজ — আর নিচে
 * "আমার বিদ্যালয়" (অন্য বিদ্যালয়ে প্রবেশ / বদলির আবেদন)।
 */
export default function MyProfilePage() {
  const { user } = useAuth();
  if (!user?.uid) {
    return (
      <Card>
        <EmptyState icon={UserRound} title="লগইন করুন" message="নিজের প্রোফাইল দেখতে লগইন করুন।" />
      </Card>
    );
  }
  return <TeacherDetailPage memberIdProp={user.uid} />;
}

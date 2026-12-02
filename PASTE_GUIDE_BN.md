# টিচার ম্যানেজমেন্ট — ফাইল বসানোর নির্দেশনা

সব ফাইল `D:\web site\ResultWeb` ফোল্ডারে বসাবেন। নিচের তালিকার প্রতিটি ফাইল
তার নিজের জায়গায় যাবে — `src/` দিয়ে শুরু হওয়া পথ অনুযায়ী।

## নতুন ফাইল — ৭টি (আগে ছিল না, নতুন করে তৈরি করতে হবে)

- `src/pages/AdminPanelPage.jsx`
- `src/pages/TeacherDetailPage.jsx`
- `src/pages/MyProfilePage.jsx`
- `src/components/teachers/TeacherAssignmentsEditor.jsx`
- `src/components/teachers/TeacherSubjectMarksForm.jsx`
- `src/services/database/teacherAssignmentService.js`
- `src/services/database/homeworkService.js`

## বদলানো ফাইল — ১৫টি (আগের ফাইলের জায়গায় বসবে)

- `src/App.jsx`
- `src/components/layout/AppLayout.jsx`
- `src/components/layout/Sidebar.jsx`
- `src/components/onboarding/AuthHome.jsx`
- `src/components/results/SpreadsheetMarksGrid.jsx`
- `src/context/AuthContext.jsx`
- `src/context/SchoolDataContext.jsx`
- `src/hooks/useResults.js`
- `src/pages/ResultsPage.jsx`
- `src/pages/TeacherManagementPage.jsx`
- `src/services/authService.js`
- `src/services/database/centralSchoolStore.js`
- `src/services/database/dbPaths.js`
- `src/services/database/index.js`
- `src/services/database/memberService.js`

## ডাটাবেসের নিয়ম (database.rules.json) বদলাতে হবে না

বাড়ির কাজ ও দায়িত্ব আগের অনুমোদিত পথের ভেতরেই আছে
(`sessions/{year}/homework/...` ও শিক্ষকের নিজের রেকর্ড) — নতুন নিয়ম লাগবে না।

## চালু করার ধাপ

```
npm run build
firebase deploy --only hosting
```

তারপর ব্রাউজারে হার্ড রিফ্রেশ (Ctrl + Shift + R)।

## যা যা পরীক্ষা করবেন

1. সাইডবারে "অ্যাডমিন প্যানেল" ও "আমার প্রোফাইল" এসেছে কি না।
2. শিক্ষক ম্যানেজমেন্টে শিক্ষকের নামে ক্লিক করলে বিস্তারিত আসে কি না।
3. দায়িত্ব সেভ করে রেজাল্টে গেলে শুধু নিজের বিষয়ের ঘরেই লেখা যায় কি না।
4. লগইনে অন্য বিদ্যালয় বেছে "আবেদন করুন" আসে কি না।
5. বাড়ির কাজ দিলে তালিকায় আসে কি না।

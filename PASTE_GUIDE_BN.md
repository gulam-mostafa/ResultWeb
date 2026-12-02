# টিচার ম্যানেজমেন্ট — ফাইল বসানোর নির্দেশনা (ব্যাচ ১ + ব্যাচ ২ একসাথে)

এই একটাই জিপে সব আছে — আগের teacher-mgmt.zip আর আলাদা করে বসাতে হবে না।
সব ফাইল `D:\web site\ResultWeb` ফোল্ডারে বসাবেন। `src/` দিয়ে শুরু হওয়া
পথ অনুযায়ী বসবে; `database.rules.json` যাবে প্রজেক্টের মূল ফোল্ডারে (src-এর বাইরে)।

## ব্যাচ ২-এ নতুন ফাইল — ১টি

- `src/services/database/accountDeletionService.js`

## ব্যাচ ২-এ বদলানো ফাইল — ৭টি (আগের ফাইলের জায়গায় বসবে)

- `src/pages/TeacherDetailPage.jsx`
- `src/context/AuthContext.jsx`
- `src/services/database/centralSchoolStore.js`
- `src/services/database/memberService.js`
- `src/services/database/dbPaths.js`
- `src/services/database/index.js`
- `src/services/firebaseAuthService.js`
- `database.rules.json` (প্রজেক্টের মূল ফোল্ডারে)

## ব্যাচ ১-এর বাকি ফাইল — ১৬টি (এই জিপেই আছে, একইভাবে বসবে)

- `src/App.jsx`
- `src/components/layout/AppLayout.jsx`
- `src/components/layout/Sidebar.jsx`
- `src/components/onboarding/AuthHome.jsx`
- `src/components/results/SpreadsheetMarksGrid.jsx`
- `src/components/teachers/TeacherAssignmentsEditor.jsx`
- `src/components/teachers/TeacherSubjectMarksForm.jsx`
- `src/context/SchoolDataContext.jsx`
- `src/hooks/useResults.js`
- `src/pages/AdminPanelPage.jsx`
- `src/pages/MyProfilePage.jsx`
- `src/pages/ResultsPage.jsx`
- `src/pages/TeacherManagementPage.jsx`
- `src/services/authService.js`
- `src/services/database/homeworkService.js`
- `src/services/database/teacherAssignmentService.js`

মোট: ২৪টি src ফাইল + database.rules.json।

## চালু করার ধাপ — ক্রমটি মানতে হবে

প্রথমে ডাটাবেসের নিয়ম (না হলে ডিলিট ইউজারের সংরক্ষণাগার লেখা যাবে না):

```
firebase deploy --only database
```

তারপর বিল্ড ও হোস্টিং:

```
npm run build
firebase deploy --only hosting
```

তারপর ব্রাউজারে হার্ড রিফ্রেশ (Ctrl + Shift + R)।

## যা যা পরীক্ষা করবেন (ব্যাচ ২)

1. অন্যের প্রোফাইলে গিয়ে দেখুন — এডিট বাটন, দায়িত্ব সেট, এন্ট্রির ঘর, বাড়ির
   কাজ দেওয়া — কিছুই করা যায় না; শুধু পড়া যায়।
2. নিজের প্রোফাইলে "দায়িত্ব সেট করুন" বাটনে ক্লিক করলে পপআপ আসে কি না।
3. বদলির আবেদন করার পর "আবেদন বাতিল করুন" বাটন আসে কি না।
4. বদলির ফর্মে "এই বিদ্যালয়েও থাকতে চাই" টিক আছে কি না; টিক তুললে
   সতর্কতা আসে কি না।
5. "অ্যাকাউন্ট ডিলিট করুন" অংশে দায়িত্ব হস্তান্তর, পাসওয়ার্ড, ডিলিট
   বাটন আসে কি না (আসল অ্যাকাউন্ট দিয়ে পরীক্ষা করবেন না — ডিলিট স্থায়ী)।

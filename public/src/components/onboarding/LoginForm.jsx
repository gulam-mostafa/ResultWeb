import { AuthFormActions, Directory, Field, RoleCards } from './AuthFormParts.jsx';

export default function LoginForm({
  kind = 'teacher',
  onKindChange = () => {},
  directory = {},
  onDirectoryChange = () => {},
  schools = [],
  adding = false,
  onAddSchool = () => {},
  onCancelAdd = () => {},
  newName = '',
  onNewNameChange = () => {},
  fullName = '',
  onFullNameChange = () => {},
  identity = '',
  onIdentityChange = () => {},
  password = '',
  onPasswordChange = () => {},
  notice = '',
  isSubmitting = false,
  onSubmit = () => {},
  schoolName = 'বিদ্যালয় নির্বাচন করুন',
}) {
  return <>
    <form onSubmit={onSubmit} className="space-y-4">
      <div><p className="label-base">আপনার পরিচয়</p><RoleCards kind={kind} onChange={onKindChange} /></div>
      <Directory value={directory} onChange={onDirectoryChange} schools={schools} allowAdd={kind === 'teacher'} adding={adding} onAdd={onAddSchool} newName={newName} setNewName={onNewNameChange} />
      {kind === 'teacher' && adding ? (
        <>
          <Field label="আপনার পূর্ণ নাম" value={fullName} onChange={(e) => onFullNameChange(e.target.value)} placeholder="পূর্ণ নাম লিখুন" />
          <button type="button" onClick={onCancelAdd} className="w-full rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
            বাতিল করুন — আগের স্কুলে ফিরে যান
          </button>
        </>
      ) : null}
      {kind === 'teacher' && !adding ? (
        <button type="button" onClick={onAddSchool} className="w-full rounded-xl border border-brand-300 bg-brand-50 px-4 py-2.5 text-sm font-bold text-brand-800 transition hover:bg-brand-100 dark:border-brand-700 dark:bg-brand-900/30 dark:text-brand-200 dark:hover:bg-brand-900/50">
          আরেকটি স্কুলের কার্যক্রম চালু করুন
        </button>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={kind === 'teacher' ? 'মোবাইল / ইমেইল' : 'রোল নম্বর / অভিভাবকের মোবাইল'} value={identity} onChange={(e) => onIdentityChange(e.target.value)} placeholder="প্রবেশের তথ্য"/>
        <Field label="পাসওয়ার্ড / জন্ম তারিখ" type="password" value={password} onChange={(e) => onPasswordChange(e.target.value)} placeholder="আপনার পাসওয়ার্ড"/>
      </div>
      <AuthFormActions notice={notice} isSubmitting={isSubmitting} submitLabel="লগইন করুন" />
    </form>
  </>;
}

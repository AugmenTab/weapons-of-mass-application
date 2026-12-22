import { Navigate, Route, Routes } from 'react-router-dom';
import { PersonalHomePage } from './PersonalHomePage';
import { PersonalLayout } from './PersonalLayout';
import { PersonalSignInPage } from './PersonalSignInPage';
import { ActivityDetailPage } from './ledger/ActivityDetailPage';
import { ImportPage } from './ledger/ImportPage';
import { LedgerListPage } from './ledger/LedgerListPage';
import { QuickAddPage } from './ledger/QuickAddPage';

export function PersonalApp() {
  return (
    <Routes>
      <Route path="/signin" element={<PersonalSignInPage />} />
      <Route element={<PersonalLayout />}>
        <Route path="/" element={<PersonalHomePage />} />
        <Route path="/ledger" element={<LedgerListPage />} />
        <Route path="/ledger/new" element={<QuickAddPage />} />
        <Route path="/ledger/import" element={<ImportPage />} />
        <Route path="/ledger/activities/:id" element={<ActivityDetailPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

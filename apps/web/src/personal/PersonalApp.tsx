import { Navigate, Route, Routes } from 'react-router-dom';
import { PersonalHomePage } from './PersonalHomePage';
import { OpeningsPage } from './OpeningsPage';
import { PersonalLayout } from './PersonalLayout';
import { PersonalSignInPage } from './PersonalSignInPage';
import { ApplicationsPage } from './applications/ApplicationsPage';
import { ActivityDetailPage } from './ledger/ActivityDetailPage';
import { LeadListPage, LeadPage, NewLeadPage, PilotPage } from './leads/LeadPages';
import { ImportPage } from './ledger/ImportPage';
import { LedgerListPage } from './ledger/LedgerListPage';
import { QuickAddPage } from './ledger/QuickAddPage';
import {
  ProfileImportPage,
  ProfileLayout,
  ProfileOverviewPage,
  ProfileSectionPage,
} from './profile/ProfilePages';
import { CommercialPage, OverviewPage } from './reports/OverviewPage';
import { ReportViewPage, SavedPage } from './reports/ReportViewPage';
import { WeeklyPage } from './reports/WeeklyPage';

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
        <Route path="/reports" element={<OverviewPage />} />
        <Route path="/reports/weekly" element={<WeeklyPage />} />
        <Route path="/reports/commercial" element={<CommercialPage />} />
        <Route path="/reports/saved" element={<SavedPage />} />
        <Route path="/reports/view/:id" element={<ReportViewPage />} />
        <Route path="/openings" element={<OpeningsPage />} />
        <Route path="/leads" element={<LeadListPage />} />
        <Route path="/leads/new" element={<NewLeadPage />} />
        <Route path="/leads/pilot" element={<PilotPage />} />
        <Route path="/leads/:id" element={<LeadPage />} />
        <Route path="/applications" element={<ApplicationsPage />} />
        <Route path="/profile" element={<ProfileLayout />}>
          <Route index element={<ProfileOverviewPage />} />
          <Route path="import" element={<ProfileImportPage />} />
          <Route path=":section" element={<ProfileSectionPage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

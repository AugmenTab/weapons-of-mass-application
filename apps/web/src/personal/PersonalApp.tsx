import { Navigate, Route, Routes } from 'react-router-dom';
import { PersonalHomePage } from './PersonalHomePage';
import { PersonalLayout } from './PersonalLayout';
import { PersonalSignInPage } from './PersonalSignInPage';

export function PersonalApp() {
  return (
    <Routes>
      <Route path="/signin" element={<PersonalSignInPage />} />
      <Route element={<PersonalLayout />}>
        <Route path="/" element={<PersonalHomePage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

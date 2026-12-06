import { createBrowserRouter, Navigate, Outlet } from 'react-router'
import { Shell } from './components/Shell.tsx'
import { RequireAuth } from './components/RequireAuth.tsx'
import { HomePage, OrdersPage, PublishPage, TakePage } from './pages/Market.tsx'
import { ProfilePage } from './pages/Profile.tsx'
import { RequestsPage } from './pages/Requests.tsx'
import { AdminPage } from './pages/Admin.tsx'
import { TermsPage } from './pages/Terms.tsx'
import { LoginPage } from './pages/Login.tsx'
import { SettingsPage } from './pages/Settings.tsx'
import { WelcomePage } from './pages/Welcome.tsx'

export const router = createBrowserRouter([
  {
    element: (
      <Shell>
        <Outlet />
      </Shell>
    ),
    children: [
      { path: '/login', element: <LoginPage /> },
      // R1.5: public static house-rules page (linked from the footer
      // and the publish flow).
      { path: '/terms', element: <TermsPage /> },
      // R1: browsing (探索／接單) is anonymous-capable; acting requires
      // a session (RequireAuth bounces to /login with a next= redirect).
      { path: '/', element: <HomePage /> },
      { path: '/take', element: <TakePage /> },
      {
        path: '/publish',
        element: (
          <RequireAuth>
            <PublishPage />
          </RequireAuth>
        ),
      },
      {
        path: '/orders',
        element: (
          <RequireAuth>
            <OrdersPage />
          </RequireAuth>
        ),
      },
      {
        path: '/requests',
        element: (
          <RequireAuth>
            <RequestsPage />
          </RequireAuth>
        ),
      },
      {
        path: '/admin',
        element: (
          <RequireAuth>
            <AdminPage />
          </RequireAuth>
        ),
      },
      {
        path: '/me',
        element: (
          <RequireAuth>
            <ProfilePage />
          </RequireAuth>
        ),
      },
      {
        path: '/welcome',
        element: (
          <RequireAuth>
            <WelcomePage />
          </RequireAuth>
        ),
      },
      {
        path: '/settings',
        element: (
          <RequireAuth>
            <SettingsPage />
          </RequireAuth>
        ),
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])

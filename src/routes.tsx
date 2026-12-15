import { createBrowserRouter, Navigate, Outlet } from 'react-router'
import { Shell } from './components/Shell.tsx'
import { RequireAuth } from './components/RequireAuth.tsx'
import { HomePage, OrdersPage, PublishPage, TakePage } from './pages/Market.tsx'
import { PostPage } from './pages/PostPage.tsx'

// Native React Router lazy routes split secondary pages into small on-demand chunks
// so initial home & /p/:id loads stay razor-fast.
export const router = createBrowserRouter([
  {
    element: (
      <Shell>
        <Outlet />
      </Shell>
    ),
    children: [
      {
        path: '/login',
        lazy: async () => ({ Component: (await import('./pages/Login.tsx')).LoginPage }),
      },
      {
        path: '/terms',
        lazy: async () => ({ Component: (await import('./pages/Terms.tsx')).TermsPage }),
      },
      {
        path: '/changelog',
        lazy: async () => ({ Component: (await import('./pages/Changelog.tsx')).ChangelogPage }),
      },
      {
        path: '/about',
        lazy: async () => ({ Component: (await import('./pages/About.tsx')).AboutPage }),
      },
      {
        path: '/demo',
        lazy: async () => ({ Component: (await import('./pages/Demo.tsx')).DemoPage }),
      },
      {
        path: '/stores',
        lazy: async () => ({
          Component: (await import('./pages/StoresWiki.tsx')).StoresWikiDirectoryPage,
        }),
      },
      {
        path: '/stores/:id',
        lazy: async () => ({
          Component: (await import('./pages/StoresWiki.tsx')).StoreWikiDetailPage,
        }),
      },
      // Public 1-click student verification confirmation page (works in mail in-app browsers).
      {
        path: '/verify-school',
        lazy: async () => ({
          Component: (await import('./pages/VerifySchool.tsx')).VerifySchoolPage,
        }),
      },
      // Public shareable group-buy / post page with full OG preview + actionability.
      { path: '/p/:id', element: <PostPage /> },
      // R1: browsing (探索／接單) is anonymous-capable; acting requires a session.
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
        path: '/chat',
        element: (
          <RequireAuth>
            <Outlet />
          </RequireAuth>
        ),
        children: [
          {
            index: true,
            lazy: async () => ({ Component: (await import('./pages/Chat.tsx')).ChatPage }),
          },
          {
            path: ':orderId',
            lazy: async () => ({ Component: (await import('./pages/Chat.tsx')).ChatPage }),
          },
        ],
      },
      {
        path: '/requests',
        element: (
          <RequireAuth>
            <Outlet />
          </RequireAuth>
        ),
        children: [
          {
            index: true,
            lazy: async () => ({
              Component: (await import('./pages/Requests.tsx')).RequestsPage,
            }),
          },
        ],
      },
      {
        path: '/admin',
        element: (
          <RequireAuth>
            <Outlet />
          </RequireAuth>
        ),
        children: [
          {
            index: true,
            lazy: async () => ({ Component: (await import('./pages/Admin.tsx')).AdminPage }),
          },
        ],
      },
      {
        path: '/me',
        element: (
          <RequireAuth>
            <Outlet />
          </RequireAuth>
        ),
        children: [
          {
            index: true,
            lazy: async () => ({ Component: (await import('./pages/Profile.tsx')).ProfilePage }),
          },
        ],
      },
      {
        path: '/welcome',
        element: (
          <RequireAuth>
            <Outlet />
          </RequireAuth>
        ),
        children: [
          {
            index: true,
            lazy: async () => ({ Component: (await import('./pages/Welcome.tsx')).WelcomePage }),
          },
        ],
      },
      {
        path: '/settings',
        element: (
          <RequireAuth>
            <Outlet />
          </RequireAuth>
        ),
        children: [
          {
            index: true,
            lazy: async () => ({ Component: (await import('./pages/Settings.tsx')).SettingsPage }),
          },
        ],
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])

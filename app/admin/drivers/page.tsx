import { redirect } from 'next/navigation'

// The active Admin panel and live driver management are implemented at the
// application root. This legacy route previously displayed mock data and
// non-functional approval buttons, so send Admins to the real panel.
export default function DriversPage() {
  redirect('/')
}

import { redirect } from 'next/navigation'

// This legacy route showed hard-coded demo data. The live Admin panel is at /.
export default function LegacyAdminPage() {
  redirect('/')
}

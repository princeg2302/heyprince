import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

// Backwards-compatible route: the company workspace now lives inside Chief of Staff.
export default function CompanyOfficePage() {
  redirect('/admin/chief-of-staff/');
}

import JoinPage from '@/components/platform/JoinPage';
import { welcomeBookingKey } from '@/lib/platform/welcome-booking';

// Asked on every visit: whether the booking page is on can change at any time.
export const dynamic = 'force-dynamic';
export default async function Page() { return <JoinPage bookingKey={await welcomeBookingKey()} />; }

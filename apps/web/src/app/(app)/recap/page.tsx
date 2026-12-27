/**
 * The recap without a character in the address, for a link in a chat ("open /recap"): on to the
 * recap of the character the viewer played last; without one, Home says how to get one.
 */
import { redirect } from 'next/navigation';
import { loadOwnAccounts } from '@/lib/own-accounts';
import { recapHref } from '@/lib/routes';

export default async function RecapIndexPage() {
  const [latest] = await loadOwnAccounts();
  redirect(latest ? recapHref(latest.publicId) : '/');
}

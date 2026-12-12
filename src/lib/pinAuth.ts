export const PIN_COOKIE = 'es_lan_pin';

export async function pinToken(pin: string): Promise<string> {
  const data = new TextEncoder().encode(`expense-splitter:v1:${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

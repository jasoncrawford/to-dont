// Version gate for writes (#226). Clients send CLIENT_VERSION with every push
// (in the CLIENT_VERSION_HEADER header), and POST /api/events refuses pushes
// from clients older than MIN_CLIENT_VERSION, so out-of-date code (e.g. an
// installed PWA that starts from its cached bundle) can't push results of old
// rules to every device. Its events stay in its local log, its sync status
// asks the user to reload (#228), and once it has reloaded into current code they are pushed (minus any
// auto-fades, which the client drops and works out again).
//
// Bump both when shipping a change that makes older clients' writes wrong,
// such as a change to the fading rules or a new field that affects them.

export const CLIENT_VERSION = 1;
export const MIN_CLIENT_VERSION = 1;
export const CLIENT_VERSION_HEADER = 'X-Client-Version';

// True if a push with this header value may be accepted
export function isClientVersionSupported(header: string | string[] | undefined): boolean {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return false;
  return parseInt(value, 10) >= MIN_CLIENT_VERSION;
}

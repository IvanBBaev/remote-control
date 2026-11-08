/**
 * The one command the phone shows for a computer not signed in yet (RV-UX-03, 09 F3):
 * `--relay` names the relay this phone talks to, so `remotectl login` works on a computer
 * with no config, and the enrolment token follows as `rc-enroll:…`.
 */
export function loginCommand(relayOrigin: string, enrollToken: string): string {
  return `remotectl login --relay ${relayOrigin} ${enrollToken}`;
}

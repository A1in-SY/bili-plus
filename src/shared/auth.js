export function readCookie(name) {
  const prefix = `${name}=`;
  return document.cookie.split(/;\s*/).find((cookie) => cookie.startsWith(prefix))?.slice(prefix.length) || '';
}

export function getAuth() {
  const uid = readCookie('DedeUserID');
  const csrf = readCookie('bili_jct');
  return /^\d+$/.test(uid) && csrf ? { uid, csrf } : null;
}

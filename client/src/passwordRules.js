// Password rules shown as a checklist while typing. The server checks the same rules.

/** Every account: platform admins and clinic users (server/src/lib/passwords.js). */
export const PASSWORD_RULES = [
  ['At least 12 characters', (p) => p.length >= 12],
  ['A capital letter', (p) => /\p{Lu}/u.test(p)],
  ['A number', (p) => /\p{Nd}/u.test(p)],
  ['A special character', (p) => /[^\p{L}\p{N}\s]/u.test(p)],
];

/** Every rule passes and both passwords are the same. */
export const passwordOk = (rules, password, confirm) => rules.every(([, test]) => test(password)) && password === confirm;

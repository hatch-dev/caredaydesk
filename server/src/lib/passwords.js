// Password rule for every account (platform admins and clinic users): at least 12 characters with a capital letter,
// a number and a special character. Used when accepting an invite, when resetting a forgotten password and by
// scripts/create-admin.js. The pages show the same rules as a checklist (client/src/passwordRules.js).
import { z } from 'zod';

export const strongPassword = z
  .string({ message: 'Enter a new password' })
  .min(12, 'Use at least 12 characters')
  .max(200, 'Use at most 200 characters')
  .regex(/\p{Lu}/u, 'Add a capital letter')
  .regex(/\p{Nd}/u, 'Add a number')
  .regex(/[^\p{L}\p{N}\s]/u, 'Add a special character, such as ! @ # or -');

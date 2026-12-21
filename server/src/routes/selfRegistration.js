// FD-23 self-registration: the desk sends the link (clinic app), the patient fills it in (public, no sign-in).
import { Router } from 'express';
import { clientIp } from '../lib/http.js';
import { selfRegistrationForm, sendSelfRegistration, submitSelfRegistration } from '../services/selfRegistration.js';

export const deskSelfRegistration = Router({ mergeParams: true });
deskSelfRegistration.post('/self-registrations', async (req, res) => {
  res.status(201).json(await sendSelfRegistration({ clinic: req.clinic, user: req.clinicUser, ip: clientIp(req) }, req.body));
});

export const publicSelfRegistration = Router();
publicSelfRegistration.get('/:token', async (req, res) => {
  res.json(await selfRegistrationForm(req.params.token));
});
publicSelfRegistration.post('/:token', async (req, res) => {
  res.json(await submitSelfRegistration(req.params.token, req.body, clientIp(req)));
});

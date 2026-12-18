// Choices for a practitioner's profile: common qualifications by specialty (India first, as the clinics are), and
// languages. People can still type one that isn't listed.

const QUALIFICATIONS = {
  general: ['MBBS', 'MD (General Medicine)', 'DNB (General Medicine)', 'MD (Family Medicine)', 'DNB (Family Medicine)', 'PGDCC', 'Diploma in Diabetology'],
  dental: [
    'BDS', 'MDS', 'MDS (Orthodontics)', 'MDS (Endodontics)', 'MDS (Periodontics)', 'MDS (Prosthodontics)', 'MDS (Oral & Maxillofacial Surgery)',
    'MDS (Paedodontics)', 'MDS (Oral Medicine & Radiology)', 'MDS (Oral Pathology)', 'MDS (Public Health Dentistry)', 'FDS', 'Certified Implantologist',
  ],
  physiotherapy: ['BPT', 'MPT', 'MPT (Sports)', 'MPT (Orthopaedics)', 'MPT (Neurology)', 'MPT (Cardiopulmonary)', 'MPT (Paediatrics)', 'Certified Manual Therapist', 'Dry Needling Certified'],
  dermatology: ['MBBS', 'MD (Dermatology)', 'DNB (Dermatology)', 'DVD', 'DDVL', 'Fellowship in Aesthetic Dermatology', 'Fellowship in Trichology'],
  mental_health: ['MBBS', 'MD (Psychiatry)', 'DNB (Psychiatry)', 'DPM', 'M.Phil (Clinical Psychology)', 'MA (Clinical Psychology)', 'MSc (Clinical Psychology)', 'PhD (Psychology)', 'RCI Registered'],
  eye_care: ['MBBS', 'MS (Ophthalmology)', 'DNB (Ophthalmology)', 'DO', 'FRCS (Ophthalmology)', 'B.Optom', 'M.Optom', 'Fellowship in Cornea', 'Fellowship in Retina'],
  nutrition: ['BSc (Nutrition & Dietetics)', 'MSc (Nutrition & Dietetics)', 'MSc (Food & Nutrition)', 'PG Diploma in Dietetics', 'Registered Dietitian (RD)', 'Certified Diabetes Educator'],
  ent: ['MBBS', 'MS (ENT)', 'DNB (ENT)', 'DLO', 'Fellowship in Rhinology', 'Fellowship in Otology'],
  paediatrics: ['MBBS', 'MD (Paediatrics)', 'DNB (Paediatrics)', 'DCH', 'Fellowship in Neonatology', 'DM (Neonatology)'],
  obgyn: ['MBBS', 'MS (Obstetrics & Gynaecology)', 'MD (Obstetrics & Gynaecology)', 'DNB (Obstetrics & Gynaecology)', 'DGO', 'FRCOG', 'MRCOG', 'Fellowship in Reproductive Medicine'],
  orthopaedics: ['MBBS', 'MS (Orthopaedics)', 'DNB (Orthopaedics)', 'D.Ortho', 'MCh (Orthopaedics)', 'Fellowship in Joint Replacement', 'Fellowship in Arthroscopy', 'FRCS (Ortho)'],
  cardiology: ['MBBS', 'MD (General Medicine)', 'DM (Cardiology)', 'DNB (Cardiology)', 'MCh (CTVS)', 'FACC', 'FESC'],
  neurology: ['MBBS', 'MD (General Medicine)', 'DM (Neurology)', 'DNB (Neurology)', 'MCh (Neurosurgery)'],
  gastroenterology: ['MBBS', 'MD (General Medicine)', 'DM (Gastroenterology)', 'DNB (Gastroenterology)', 'MCh (Surgical Gastroenterology)'],
  pulmonology: ['MBBS', 'MD (Pulmonary Medicine)', 'MD (Respiratory Medicine)', 'DNB (Respiratory Diseases)', 'DTCD', 'DM (Pulmonary Medicine)'],
  nephrology: ['MBBS', 'MD (General Medicine)', 'DM (Nephrology)', 'DNB (Nephrology)'],
  urology: ['MBBS', 'MS (General Surgery)', 'MCh (Urology)', 'DNB (Urology)'],
  endocrinology: ['MBBS', 'MD (General Medicine)', 'DM (Endocrinology)', 'DNB (Endocrinology)', 'Diploma in Diabetology', 'Fellowship in Diabetology'],
  oncology: ['MBBS', 'MD (Radiation Oncology)', 'DM (Medical Oncology)', 'MCh (Surgical Oncology)', 'DNB (Medical Oncology)', 'DNB (Surgical Oncology)'],
  general_surgery: ['MBBS', 'MS (General Surgery)', 'DNB (General Surgery)', 'FRCS', 'FMAS', 'FIAGES', 'MCh'],
  ayush: ['BAMS', 'MD (Ayurveda)', 'MS (Ayurveda)', 'BHMS', 'MD (Homoeopathy)', 'BUMS', 'MD (Unani)', 'BSMS', 'BNYS'],
  diagnostics: ['MBBS', 'MD (Pathology)', 'DNB (Pathology)', 'DCP', 'MD (Radiology)', 'DNB (Radiology)', 'DMRD', 'MD (Microbiology)', 'MD (Biochemistry)'],
};

// Shown after the specialty's own: degrees and memberships common across specialties.
const COMMON = ['MBBS', 'MD', 'MS', 'DNB', 'DM', 'MCh', 'MRCP', 'FRCS', 'PhD', 'Fellowship', 'Diploma'];

/** Groups for the qualifications picker: each chosen specialty's own, then the common ones not already listed. */
export function qualificationGroups(specialties) {
  const seen = new Set();
  const groups = [];
  for (const s of specialties) {
    const own = (QUALIFICATIONS[s.key] ?? []).filter((q) => !seen.has(q));
    own.forEach((q) => seen.add(q));
    if (own.length) groups.push({ label: s.label, options: own });
  }
  const rest = COMMON.filter((q) => !seen.has(q));
  return [...groups, { label: groups.length ? 'Other common' : 'Common', options: rest }];
}

const INDIAN_LANGUAGES = [
  'English', 'Hindi', 'Marathi', 'Gujarati', 'Bengali', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Punjabi', 'Odia', 'Urdu',
  'Assamese', 'Konkani', 'Tulu', 'Sindhi', 'Kashmiri', 'Nepali', 'Maithili', 'Sanskrit', 'Manipuri', 'Bhojpuri', 'Marwari',
];
const OTHER_LANGUAGES = [
  'Arabic', 'French', 'German', 'Spanish', 'Portuguese', 'Russian', 'Mandarin', 'Cantonese', 'Japanese', 'Korean', 'Indonesian',
  'Malay', 'Thai', 'Vietnamese', 'Filipino', 'Sinhala', 'Persian', 'Turkish', 'Swahili', 'Italian', 'Dutch',
];

export const LANGUAGE_GROUPS = [
  { label: 'Indian languages', options: INDIAN_LANGUAGES },
  { label: 'Other languages', options: OTHER_LANGUAGES },
];

import { useState } from 'react';
import { useForm } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import StepFrame, { runSave } from './StepFrame.jsx';

// S07 Step 3: Plan & billing
export default function StepPlan({ meta, data, save, go }) {
  // Only offered plans can be chosen (now just Free). Seats, billing cycle and start date follow from the plan.
  const offered = meta.plans.filter((p) => p.available);
  const savedPlan = offered.find((p) => p.code === data.plan?.planCode);
  const { values, set, errors, setErrors } = useForm({ planCode: (savedPlan ?? offered[0])?.code ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const choosePlan = (code) => set('planCode', code);

  const submit = () =>
    runSave(setBusy, setError, async () => {
      try {
        await save(3, { planCode: values.planCode });
        go(4);
      } catch (err) {
        setErrors(err.fields ?? {});
        throw err;
      }
    });

  return (
    <StepFrame title="Plan & billing" lead={offered.length === 1 ? `New clinics start on the ${offered[0].name} plan` : "Choose the plan the clinic starts on"} error={error} busy={busy} onSubmit={submit} onBack={() => go(2)}>
      <div className={`plan-cards${offered.length === 1 ? ' single' : ''}`} role="radiogroup" aria-label="Plan">
        {offered.map((p) => (
          <label key={p.code} className={`plan-card ${values.planCode === p.code ? 'on' : ''}`}>
            <input type="radio" name="plan" checked={values.planCode === p.code} onChange={() => choosePlan(p.code)} />
            <span className="plan-check" aria-hidden="true"><Icon name="check" size={13} strokeWidth={3} /></span>
            <div className="pname">{p.name}</div>
            <div className="price">{p.priceLabel}</div>
            <div className="audience">{p.audience}</div>
            <ul>
              {p.features.map((f) => (
                <li key={f}><Icon name="check" size={14} strokeWidth={2.4} /> {f}</li>
              ))}
            </ul>
          </label>
        ))}
      </div>
      {errors.planCode && <div className="alert error">{errors.planCode}</div>}
    </StepFrame>
  );
}

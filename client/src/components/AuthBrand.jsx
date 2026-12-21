import illustration from '../assets/auth-illustration.svg';
import Icon from './Icon.jsx';
import logoLight from '../assets/logo-light.svg';

export { Icon };

const NAMES = { admin: 'CareDayDesk Admin', clinic: 'CareDayDesk' };

/**
 * Decorative left panel with an illustration on wide screens (hidden on phones). First child of .auth-wrap.
 * children: optional extra content under the illustration. Hidden on phones too, so nothing essential goes there.
 */
export default function AuthBrand({ variant = 'admin', children }) {
  return (
    <aside className={`auth-aside${children ? ' with-copy' : ''}`} aria-label={NAMES[variant]}>
      <img className="auth-aside-logo" src={logoLight} alt="" />
      <div className="auth-aside-inner">
        <img className="auth-illustration" src={illustration} alt="" draggable="false" />
        {children}
      </div>
    </aside>
  );
}

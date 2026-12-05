// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from Faturómetro (src/landing/Landing.tsx).
/**
 * The page before signing in: what the app is for, where the data comes from
 * and what it does with it; the demo. The login is on "/entrar" (the top bar).
 */
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { signInToCloud } from '../cloud/cloud-drives';
import {
  availableProviders,
  cloudAvailable,
  providerCompany,
  providerName,
  type CloudProvider,
} from '../cloud/providers';
import { InstallSection } from '../components/InstallSection';
import { t } from '../i18n/pt-PT';
import {
  clearCloudReturn,
  takeCloudFailure,
  takeCloudReturn,
  type CloudReturn,
} from '../local/cloud-return';
import type { Me } from './api';
import { LandingJoin } from './CloudJoin';
import { LandingDay } from './LandingDay';
import { Login } from './Login';

const copy = t.landing;
const joinTexts = t.cloud.landingJoin;

export const SIGN_IN_PATH = '/entrar';

export function Landing({
  onSignedIn,
  onDemo,
  onLocal,
}: {
  onSignedIn: (me: Me) => void;
  onDemo: () => void;
  onLocal: () => void;
}) {
  const { pathname } = useLocation();
  // Back from the cloud sign-in with "Tenho a casa na cloud": the account to open.
  const [joining, setJoining] = useState<CloudReturn | null>(null);
  /** The service whose sign-in page is opening. */
  const [leaving, setLeaving] = useState<CloudProvider | null>(null);
  /** With more than one service: "Tenho a casa na cloud" shows one button per service. */
  const [choosing, setChoosing] = useState(false);
  /** The service whose sign-in failed or could not be opened. */
  const [failed, setFailed] = useState<CloudProvider | null>(null);

  useEffect(() => {
    if (!cloudAvailable()) return;
    let active = true;
    void takeCloudReturn('join').then((back) => {
      if (!active) return;
      if (back === null) {
        void takeCloudFailure('join').then((provider) => {
          if (!active || provider === null) return;
          clearCloudReturn('join');
          setFailed(provider);
        });
        return;
      }
      clearCloudReturn('join');
      setJoining(back);
    });
    return () => {
      active = false;
    };
  }, []);

  if (joining !== null) {
    return (
      <section className="card">
        <LandingJoin signIn={joining} onDone={onLocal} onCancel={() => setJoining(null)} />
      </section>
    );
  }

  const providers = availableProviders();
  const join = (provider: CloudProvider) => {
    setLeaving(provider);
    setFailed(null);
    void signInToCloud(provider, 'join').catch(() => {
      setLeaving(null);
      setFailed(provider);
    });
  };

  if (pathname === SIGN_IN_PATH) {
    return (
      <>
        <Link to="/" className="back-link">
          {copy.back}
        </Link>
        <Login onSignedIn={onSignedIn} />
      </>
    );
  }

  return (
    <div className="landing">
      <section className="landing-hero">
        <div className="landing-hero-copy">
          <h1 className="landing-title">{copy.title}</h1>
          <p className="landing-lead">{copy.lead}</p>
          {choosing ? (
            <div className="landing-choose">
              <p className="landing-choose-title">{joinTexts.choose}</p>
              <div className="landing-actions">
                {providers.map((provider) => (
                  <button
                    key={provider}
                    type="button"
                    className="secondary"
                    disabled={leaving !== null}
                    onClick={() => join(provider)}
                  >
                    {leaving === provider
                      ? joinTexts.leaving(providerCompany(provider))
                      : joinTexts.from(providerName(provider))}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="link-button"
                disabled={leaving !== null}
                onClick={() => setChoosing(false)}
              >
                {joinTexts.back}
              </button>
            </div>
          ) : (
            <div className="landing-actions">
              <button type="button" className="primary" onClick={onDemo}>
                {t.demo.title}
              </button>
              <button type="button" className="secondary" onClick={onLocal}>
                {t.local.title}
              </button>
              {providers.length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  disabled={leaving !== null}
                  onClick={() => {
                    const [only] = providers;
                    if (only !== undefined && providers.length === 1) join(only);
                    else setChoosing(true);
                  }}
                >
                  {leaving !== null
                    ? joinTexts.leaving(providerCompany(leaving))
                    : joinTexts.button}
                </button>
              )}
            </div>
          )}
          {failed !== null && (
            <p className="server-banner" role="alert">
              {t.cloud.failed(providerName(failed))}
            </p>
          )}
          {!choosing && (
            <>
              <p className="hint">
                <strong>{t.demo.introLabel}</strong> {t.demo.intro}
              </p>
              <p className="hint">
                <strong>{t.local.introLabel}</strong> {t.local.intro}
              </p>
              {providers.length > 0 && (
                <p className="hint">
                  <strong>{joinTexts.introLabel}</strong>{' '}
                  {joinTexts.intro(providers.map(providerName))}
                </p>
              )}
            </>
          )}
        </div>
        {/* Scrolls without "#como-funciona" in the address: reopening the app starts at the top. */}
        <a
          href="#como-funciona"
          className="landing-more"
          onClick={(event) => {
            event.preventDefault();
            document.getElementById('como-funciona')?.scrollIntoView({ block: 'start' });
          }}
        >
          {copy.howItWorksLink}
        </a>
        <LandingDay />
      </section>

      <section className="landing-band" aria-labelledby="landing-features">
        <h2 id="landing-features">{copy.features.title}</h2>
        <div className="landing-grid">
          {copy.features.items.map((item) => (
            <article key={item.title} className="landing-feature">
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-band" aria-labelledby="landing-sources">
        <h2 id="landing-sources">{copy.sources.title}</h2>
        <div className="landing-grid landing-grid-two">
          {copy.sources.items.map((item, index) => (
            <article key={item.title} className="landing-source">
              <SourceIcon kind={index === 0 ? 'shelly' : 'file'} />
              <div>
                <h3>{item.title}</h3>
                <p>{item.body}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-band landing-band-ink" aria-labelledby="landing-privacy">
        <h2 id="landing-privacy">{copy.privacy.title}</h2>
        <ul className="landing-privacy">
          {copy.privacy.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <section className="landing-band" id="como-funciona" aria-labelledby="landing-steps">
        <h2 id="landing-steps">{copy.steps.title}</h2>
        <ol className="landing-steps">
          {copy.steps.items.map((step) => (
            <li key={step.title}>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <InstallSection />
    </div>
  );
}

/** A meter on a DIN rail, or a downloaded file. */
function SourceIcon({ kind }: { kind: 'shelly' | 'file' }) {
  return (
    <svg
      className="landing-source-icon"
      width="40"
      height="40"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === 'shelly' ? (
        <>
          <rect x="6" y="3" width="12" height="18" rx="2" />
          <path d="M3 9h3M18 9h3M3 15h3M18 15h3" />
          <path d="M12.5 7l-2.5 5h4l-2.5 5" />
        </>
      ) : (
        <>
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
          <path d="M9 13h6M9 17h6" />
        </>
      )}
    </svg>
  );
}

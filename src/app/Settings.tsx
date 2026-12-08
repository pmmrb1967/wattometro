// SPDX-License-Identifier: AGPL-3.0-or-later
import { AdminSection } from './AdminStats';
import { AiSection } from './AiSettings';
import { BackupSection } from './BackupSection';
import { isDemo } from '../demo/mode';
import { AlertSection } from './AlertSettings';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { InstallSection } from '../components/InstallSection';
import { t } from '../i18n/pt-PT';
import { SettingsGroup, SettingsTabs } from './SettingsGroup';
import { useActiveGroup } from './use-active-group';
import { isLocal } from '../local/mode';
import { OWN_INSTALL_URL } from './build-info';
import { LocalDataSection } from './LocalData';
import { ThemeSection } from './ThemeSection';
import { changePassword, renameHousehold } from './api';
import { DevicesSection } from './Devices';
import { EredesImportSection } from './EredesImport';
import { InstallationSection } from './Installation';
import { LocationSection } from './Location';
import { failureText, useSession } from './session';
import { StatusLine, type Status } from './StatusLine';
import { TariffSection } from './Tariff';

/** Same minimum as the server (server/src/password.ts), checked here for a quicker message. */
const MIN_PASSWORD_LENGTH = 12;

function HouseholdForm() {
  const { me, update, signOut } = useSession();
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name')).trim();
    setStatus({ kind: 'busy' });
    const outcome = await renameHousehold(name);
    if (outcome.ok) {
      update(outcome.me);
      setStatus({ kind: 'done', text: t.settings.household.saved });
      return;
    }
    const text = failureText(outcome, t.settings.household.invalid);
    if (text === null) signOut();
    else setStatus({ kind: 'error', text });
  }

  return (
    <form className="card form" onSubmit={submit}>
      <h2>{t.settings.household.title}</h2>
      <label>
        {t.settings.household.name}
        <input name="name" defaultValue={me.householdName} maxLength={60} required />
      </label>
      <StatusLine status={status} />
      <button type="submit" className="primary" disabled={status.kind === 'busy'}>
        {status.kind === 'busy' ? t.settings.household.saving : t.settings.household.save}
      </button>
    </form>
  );
}

function PasswordForm() {
  const { me, signOut } = useSession();
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const texts = t.settings.password;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const current = String(form.get('current'));
    const next = String(form.get('next'));
    if (next.length < MIN_PASSWORD_LENGTH) {
      setStatus({ kind: 'error', text: texts.tooShort(MIN_PASSWORD_LENGTH) });
      return;
    }
    if (next !== String(form.get('repeat'))) {
      setStatus({ kind: 'error', text: texts.mismatch });
      return;
    }
    setStatus({ kind: 'busy' });
    const outcome = await changePassword(current, next);
    if (outcome.ok) {
      formElement.reset();
      setStatus({ kind: 'done', text: texts.done });
      return;
    }
    const text = failureText(outcome, texts.wrong);
    if (text === null) signOut();
    else setStatus({ kind: 'error', text });
  }

  return (
    <form className="card form" onSubmit={submit}>
      <h2>{texts.title}</h2>
      {/* Lets password managers attach the new password to the right account. */}
      <input type="email" autoComplete="username" hidden readOnly value={me.email} />
      <label>
        {texts.current}
        <input name="current" type="password" autoComplete="current-password" required />
      </label>
      <label>
        {texts.next(MIN_PASSWORD_LENGTH)}
        <input
          name="next"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          required
        />
      </label>
      <label>
        {texts.repeat}
        <input
          name="repeat"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          required
        />
      </label>
      <StatusLine status={status} />
      <button type="submit" className="primary" disabled={status.kind === 'busy'}>
        {status.kind === 'busy' ? texts.submitting : texts.submit}
      </button>
    </form>
  );
}

/** The page's groups, most used first: [id, name]. */
const GROUPS = t.settings.groups;

/** The local mode's settings: no account, no Shelly, no alerts; the data in this browser. */
/** The register of the house's equipment lives on its own page (Equipment.tsx). */
function EquipmentSection() {
  return (
    <section className="card">
      <h2>{t.equipment.settingsTitle}</h2>
      <p>{t.equipment.settingsText}</p>
      <Link to="/equipamentos">{t.equipment.settingsLink}</Link>
    </section>
  );
}

function LocalSettings() {
  const groups = GROUPS.filter(([id]) => id !== 'avisos').map(([id, name]) =>
    id === 'conta' ? ([id, t.local.lookGroup] as const) : ([id, name] as const),
  );
  const active = useActiveGroup(groups);
  return (
    <>
      <h1>{t.settings.title}</h1>
      <SettingsTabs label={t.settings.tocLabel} groups={groups} active={active} />

      <SettingsGroup id="tarifario" active={active}>
        <TariffSection />
      </SettingsGroup>
      <SettingsGroup id="dados" active={active}>
        <LocalDataSection />
        <EredesImportSection />
        <section className="card">
          <h2>{t.settings.devices.title}</h2>
          <p>{t.local.shellyUnavailable}</p>
          <p className="hint">
            {t.local.shelly}{' '}
            <a href={OWN_INSTALL_URL} target="_blank" rel="noreferrer">
              {t.local.shellyLink}
            </a>
          </p>
        </section>
      </SettingsGroup>
      <SettingsGroup id="ia" active={active}>
        <AiSection />
      </SettingsGroup>
      <SettingsGroup id="casa" active={active}>
        <LocationSection />
        <InstallationSection />
        <EquipmentSection />
      </SettingsGroup>
      <SettingsGroup id="conta" active={active}>
        <ThemeSection />
        <InstallSection />
      </SettingsGroup>
    </>
  );
}

export function Settings() {
  if (isLocal()) return <LocalSettings />;
  return <AccountSettings />;
}

function AccountSettings() {
  const { me, signOut } = useSession();
  const groups = me.admin ? [...GROUPS, t.settings.adminGroup] : GROUPS;
  const active = useActiveGroup(groups);
  return (
    <>
      <h1>{t.settings.title}</h1>
      <SettingsTabs label={t.settings.tocLabel} groups={groups} active={active} />

      <SettingsGroup id="tarifario" active={active}>
        <TariffSection />
      </SettingsGroup>
      <SettingsGroup id="dados" active={active}>
        <EredesImportSection />
        <DevicesSection />
        {/* The demonstration's house is in the browser and goes back as it was. */}
        {!isDemo() && <BackupSection />}
      </SettingsGroup>
      <SettingsGroup id="avisos" active={active}>
        <AlertSection />
      </SettingsGroup>
      <SettingsGroup id="ia" active={active}>
        <AiSection />
      </SettingsGroup>
      <SettingsGroup id="casa" active={active}>
        <HouseholdForm />
        <LocationSection />
        <InstallationSection />
        <EquipmentSection />
      </SettingsGroup>
      <SettingsGroup id="conta" active={active}>
        <section className="card">
          <h2>{t.settings.account.title}</h2>
          <p>{t.settings.account.signedInAs(me.email)}</p>
          <p className="hint">{t.settings.account.sessionNote}</p>
          <button type="button" className="secondary" onClick={signOut}>
            {t.settings.account.logout}
          </button>
        </section>
        <PasswordForm />
        <ThemeSection />
        <InstallSection />
      </SettingsGroup>
      {me.admin && (
        <SettingsGroup id={t.settings.adminGroup[0]} active={active}>
          <AdminSection />
        </SettingsGroup>
      )}
    </>
  );
}

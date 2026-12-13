// SPDX-License-Identifier: AGPL-3.0-or-later
/** Settings → Devices: the Shellies that may send readings, and their tokens. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { t } from '../i18n/pt-PT';
import { formatLisbonDateTime } from '../lib/time';
import { DEVICE_ROLES, type DeviceRole } from '../domain/device-role';
import { LEFT_ON_CHOICES_MIN } from '../domain/plug-left-on';
import {
  createDevice,
  createLinkToken,
  fetchDevices,
  revokeDevice,
  updateDevice,
  type Device,
  type DeviceChange,
} from './api';
import { useAppliances } from './appliances-store';
import { SOURCE_URL } from './build-info';
import { failureText, useSession } from './session';
import { StatusLine, type Status } from './StatusLine';

const texts = t.settings.devices;
export const INSTRUCTIONS_URL = `${SOURCE_URL}/blob/main/shelly/README.md`;

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(value).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <div className="copy-field">
      <span className="copy-label">{label}</span>
      <code>{value}</code>
      <button type="button" className="secondary" onClick={copy}>
        {copied ? texts.copied : texts.copy}
      </button>
    </div>
  );
}

/** "30 min", "2 h", "1 h 30 min". */
function minutesText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

function RoleSelect({ value }: { value?: DeviceRole }) {
  return (
    <label>
      {texts.role}
      <select name="role" defaultValue={value ?? 'house'}>
        {DEVICE_ROLES.map((role) => (
          <option key={role} value={role}>
            {texts.roles[role]}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The form's name and role, and how the app may switch it when the form says. */
function readDevice(form: HTMLFormElement): DeviceChange {
  const data = new FormData(form);
  const role = DEVICE_ROLES.find((item) => item === data.get('role')) ?? 'house';
  const change: DeviceChange = { name: String(data.get('name')).trim(), role };
  if (data.has('switching')) {
    const keepOn = data.get('keepOn') === 'on';
    change.keepOn = keepOn;
    change.keepOnNote = keepOn ? String(data.get('keepOnNote') ?? '').trim() || null : null;
    change.canShed = !keepOn && data.get('canShed') === 'on';
  }
  if (data.has('plugged')) {
    const labels = data.getAll('applianceLabel').map(String);
    change.applianceLabels = labels.length > 0 ? labels : null;
    const after = Number(data.get('leftOnAfterMin'));
    change.leftOnAfterMin = after > 0 ? after : null;
  }
  return change;
}

/**
 * What is plugged into a plug (src/domain/plug-appliance.ts): none ticked is
 * a plug for several appliances (the kitchen's), never warned about.
 */
function PluggedFields({ device, labels }: { device: Device; labels: readonly string[] }) {
  const chosen = device.applianceLabels ?? [];
  const key = (label: string) => label.trim().toLocaleLowerCase('pt');
  // The names known, and those chosen that no appliance has any more.
  const names = [
    ...labels,
    ...chosen.filter((label) => !labels.some((item) => key(item) === key(label))),
  ];
  return (
    <fieldset className="device-plugged">
      <legend>{texts.plugged}</legend>
      <input type="hidden" name="plugged" value="1" />
      {names.length === 0 ? (
        <p className="hint">{texts.pluggedNone}</p>
      ) : (
        names.map((label) => (
          <label key={label} className="checkbox">
            <input
              type="checkbox"
              name="applianceLabel"
              value={label}
              defaultChecked={chosen.some((item) => key(item) === key(label))}
            />
            <span>{label}</span>
          </label>
        ))
      )}
      <p className="hint">{texts.pluggedHint}</p>
      <label>
        {texts.leftOn}
        <select name="leftOnAfterMin" defaultValue={String(device.leftOnAfterMin ?? 0)}>
          <option value="0">{texts.leftOnNever}</option>
          {LEFT_ON_CHOICES_MIN.map((minutes) => (
            <option key={minutes} value={minutes}>
              {texts.leftOnChoice(minutesText(minutes))}
            </option>
          ))}
          {device.leftOnAfterMin !== null &&
            !LEFT_ON_CHOICES_MIN.some((minutes) => minutes === device.leftOnAfterMin) && (
              <option value={device.leftOnAfterMin}>{minutesText(device.leftOnAfterMin)}</option>
            )}
        </select>
      </label>
      <p className="hint">{texts.leftOnHint}</p>
    </fieldset>
  );
}

/**
 * A plug's or circuit's switching (docs/shelly.md, "Ligar e desligar"): an
 * appliance not to interrupt is never shed, so that box goes off with it.
 */
function SwitchingFields({ device }: { device: Device }) {
  const [keepOn, setKeepOn] = useState(device.keepOn);
  return (
    <fieldset className="device-switching">
      <legend>{texts.switching}</legend>
      <input type="hidden" name="switching" value="1" />
      <label className="checkbox">
        <input
          type="checkbox"
          name="keepOn"
          checked={keepOn}
          onChange={(event) => setKeepOn(event.target.checked)}
        />
        <span>{texts.keepOn}</span>
      </label>
      {keepOn && (
        <label>
          {texts.keepOnNote}
          <input
            name="keepOnNote"
            defaultValue={device.keepOnNote ?? ''}
            maxLength={80}
            placeholder={texts.keepOnPlaceholder}
          />
        </label>
      )}
      <label className="checkbox">
        <input type="checkbox" name="canShed" defaultChecked={device.canShed} disabled={keepOn} />
        <span>{texts.canShed}</span>
      </label>
      <p className="hint">{texts.switchingHint}</p>
    </fieldset>
  );
}

/**
 * The plug's fast channel (docs/shelly.md, "Canal rápido"): a token of its
 * own, shown once inside the address the plug connects to.
 */
function LinkField({ device }: { device: Device }) {
  const { signOut } = useSession();
  const [token, setToken] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  async function create() {
    if (device.hasLink && !window.confirm(texts.linkConfirm)) return;
    setStatus({ kind: 'busy' });
    const outcome = await createLinkToken(device.id);
    if (outcome.ok) {
      setToken(outcome.token);
      setStatus({ kind: 'idle' });
      return;
    }
    const text = failureText(outcome, t.errors.unavailable);
    if (text === null) signOut();
    else setStatus({ kind: 'error', text });
  }

  if (token !== null) {
    const address = `${window.location.origin.replace(/^http/, 'ws')}/v1/plugs/link?token=${token}`;
    return (
      <div className="created" role="status">
        <h3>{texts.linkCreated(device.name)}</h3>
        <p className="error">{texts.linkWarning}</p>
        <CopyField label={texts.linkAddress} value={address} />
        <button type="button" className="secondary" onClick={() => setToken(null)}>
          {texts.done}
        </button>
      </div>
    );
  }
  return (
    <details className="adjust device-link">
      <summary>{texts.link}</summary>
      <p className="hint">{texts.linkIntro}</p>
      <StatusLine status={status} />
      <button
        type="button"
        className="secondary"
        disabled={status.kind === 'busy'}
        onClick={() => void create()}
      >
        {device.hasLink ? texts.linkAgain : texts.linkNew}
      </button>
    </details>
  );
}

function DeviceItem({
  device,
  labels,
  onRemove,
  onRename,
}: {
  device: Device;
  /** The named appliances' names, for what is plugged into a plug. */
  labels: readonly string[];
  onRemove: () => void;
  /** Resolves to an error text, or null once saved. */
  onRename: (change: DeviceChange) => Promise<string | null>;
}) {
  const [renaming, setRenaming] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const change = readDevice(event.currentTarget);
    setStatus({ kind: 'busy' });
    const error = await onRename(change);
    if (error === null) {
      setStatus({ kind: 'idle' });
      setRenaming(false);
    } else {
      setStatus({ kind: 'error', text: error });
    }
  }

  if (renaming) {
    return (
      <li className="device">
        <form className="form device-rename" onSubmit={(event) => void rename(event)}>
          <label>
            {texts.name}
            <input name="name" defaultValue={device.name} maxLength={60} required autoFocus />
          </label>
          <RoleSelect value={device.role} />
          <p className="hint">{texts.roleHint}</p>
          {device.role !== 'house' && <PluggedFields device={device} labels={labels} />}
          {device.role !== 'house' && <SwitchingFields device={device} />}
          <StatusLine status={status} />
          <div className="actions">
            <button type="submit" className="primary" disabled={status.kind === 'busy'}>
              {texts.save}
            </button>
            <button type="button" className="secondary" onClick={() => setRenaming(false)}>
              {texts.cancel}
            </button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className="device">
      <div>
        <strong>{device.name}</strong>{' '}
        <span className="hint">· {texts.roleShort[device.role]}</span>
        {device.role !== 'house' && (device.keepOn || device.canShed) && (
          <span className="hint">
            {' · '}
            {device.keepOn ? texts.keepOnShort(device.keepOnNote) : texts.shedShort}
          </span>
        )}
        {device.role !== 'house' && device.applianceLabels && (
          <span className="hint">
            {' · '}
            {texts.pluggedShort(device.applianceLabels.join(', '))}
          </span>
        )}
        {device.role !== 'house' && device.hasLink && (
          <span className="hint">
            {' · '}
            {texts.linkShort}
          </span>
        )}
        {device.role !== 'house' && device.leftOnAfterMin !== null && (
          <span className="hint">
            {' · '}
            {texts.leftOnShort(minutesText(device.leftOnAfterMin))}
          </span>
        )}
        <p className="hint">
          {device.lastSeenAt === null
            ? texts.neverSeen
            : texts.lastSeen(formatLisbonDateTime(device.lastSeenAt))}
        </p>
        {device.model && device.scriptVersion && (
          <p className="hint">{texts.details(device.model, device.scriptVersion)}</p>
        )}
        {device.role !== 'house' && <LinkField device={device} />}
      </div>
      <div className="device-buttons">
        <button type="button" className="secondary" onClick={() => setRenaming(true)}>
          {texts.rename}
        </button>
        <button type="button" className="secondary danger" onClick={onRemove}>
          {texts.remove}
        </button>
      </div>
    </li>
  );
}

export function DevicesSection() {
  const { signOut, me } = useSession();
  const known = useAppliances(me.householdId);
  // One entry per name: an appliance can have several descriptors (programmes).
  const labels =
    known.kind === 'ready'
      ? [
          ...new Map(
            known.appliances.map((item) => [
              item.label.trim().toLocaleLowerCase('pt'),
              item.label.trim(),
            ]),
          ).values(),
        ].sort((a, b) => a.localeCompare(b, 'pt'))
      : [];
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);

  useEffect(() => {
    let active = true;
    void fetchDevices().then((outcome) => {
      if (!active) return;
      if (outcome.ok) setDevices(outcome.devices);
      else if (outcome.reason === 'unauthenticated') signOut();
      else setStatus({ kind: 'error', text: t.errors.unavailable });
    });
    return () => {
      active = false;
    };
  }, [signOut]);

  const fail = (text: string | null) => {
    if (text === null) signOut();
    else setStatus({ kind: 'error', text });
  };

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const { name, role } = readDevice(form);
    setStatus({ kind: 'busy' });
    const outcome = await createDevice(name, role);
    if (!outcome.ok) return fail(failureText(outcome, texts.invalid));
    form.reset();
    setStatus({ kind: 'idle' });
    setDevices((list) => [...(list ?? []), outcome.device]);
    setCreated({ name: outcome.device.name, token: outcome.token });
  }

  async function rename(device: Device, change: DeviceChange): Promise<string | null> {
    const outcome = await updateDevice(device.id, change);
    if (!outcome.ok) {
      const text = failureText(outcome, texts.invalid);
      if (text === null) signOut();
      return text ?? '';
    }
    setDevices((list) => (list ?? []).map((d) => (d.id === device.id ? { ...d, ...change } : d)));
    return null;
  }

  async function remove(device: Device) {
    if (!window.confirm(texts.removeConfirm(device.name))) return;
    const outcome = await revokeDevice(device.id);
    if (!outcome.ok) return fail(failureText(outcome, t.errors.unavailable));
    setDevices((list) => (list ?? []).filter((d) => d.id !== device.id));
  }

  return (
    <section className="card" id="dispositivos">
      <h2>{texts.title}</h2>
      <p className="hint">{texts.intro}</p>
      <p>
        <Link to="/definicoes/instalar-shelly">{t.shellySetup.link}</Link>
      </p>

      {devices === null ? (
        <p className="hint">{t.loading}</p>
      ) : devices.length === 0 ? (
        <p>{texts.none}</p>
      ) : (
        <ul className="devices">
          {devices.map((device) => (
            <DeviceItem
              labels={labels}
              key={device.id}
              device={device}
              onRemove={() => void remove(device)}
              onRename={(change) => rename(device, change)}
            />
          ))}
        </ul>
      )}

      {created && (
        <div className="created" role="status">
          <h3>{texts.createdTitle(created.name)}</h3>
          <p className="error">{texts.createdWarning}</p>
          <CopyField label={texts.url} value={`${window.location.origin}/v1/ingest`} />
          <CopyField label={texts.token} value={created.token} />
          <a href={INSTRUCTIONS_URL} target="_blank" rel="noreferrer">
            {texts.instructions}
          </a>
          <button type="button" className="secondary" onClick={() => setCreated(null)}>
            {texts.done}
          </button>
        </div>
      )}

      <form className="form device-add" onSubmit={add}>
        <label>
          {texts.name}
          <input name="name" placeholder={texts.namePlaceholder} maxLength={60} required />
        </label>
        <RoleSelect />
        <p className="hint">{texts.roleHint}</p>
        <StatusLine status={status} />
        <button type="submit" className="primary" disabled={status.kind === 'busy'}>
          {status.kind === 'busy' ? texts.adding : texts.add}
        </button>
      </form>
    </section>
  );
}

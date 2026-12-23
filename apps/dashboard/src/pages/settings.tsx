import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../lib/api.ts';

interface Row {
  name: string;
  purpose: string;
  /** Built screens link; the rest show "Coming soon" (FEAT-024 ui-design, Settings index). */
  to?: string;
  /** Owner and Admin only: Agents don't see the row (FEAT-060). */
  managers?: true;
  /** Owner only (FEAT-063 D11). */
  owner?: true;
}

/** The Settings groups from the IA (ux-foundations "Settings"), in its order. */
const GROUPS: { title: string; rows: Row[] }[] = [
  {
    title: 'Assistant and rules',
    rows: [
      {
        name: 'Assistant',
        purpose: 'Name, tone, greeting and the messages visitors see',
        to: '/settings/assistant',
      },
      {
        name: 'Rules and approvals',
        purpose: 'What your assistant may say and promise',
        to: '/settings/rules',
      },
    ],
  },
  {
    title: 'Channels and widget',
    rows: [
      { name: 'Channels', purpose: 'Where your assistant answers', to: '/settings/channels' },
      {
        name: 'Website widget',
        purpose: 'Look, install and allowed websites',
        to: '/settings/widget',
      },
    ],
  },
  {
    title: 'Business and team',
    rows: [
      {
        name: 'Business profile',
        purpose: 'Your details and opening hours',
        to: '/settings/business-profile',
      },
      { name: 'Team', purpose: 'Members and roles', to: '/settings/team' },
    ],
  },
  {
    title: 'Privacy and data',
    rows: [
      {
        name: 'Privacy and data',
        purpose: 'Privacy notice, retention and terms',
        to: '/settings/privacy',
      },
      {
        name: 'Leads and consent',
        purpose: 'Fields visitors fill in and the consent they give',
        to: '/settings/leads',
      },
      {
        name: 'Audit log',
        purpose: 'Every decision and change, verifiable',
        to: '/settings/audit',
        managers: true,
      },
      {
        name: 'Export all data',
        purpose: 'Download everything your business has stored with us',
        to: '/settings/export',
        managers: true,
      },
      {
        name: 'Support access',
        purpose: 'Let KakiAgent support see your account, read-only, for a set time',
        to: '/settings/support-access',
        owner: true,
      },
      {
        name: 'Ownership and deletion',
        purpose: 'Hand the business to an Admin, or delete it',
        to: '/settings/ownership',
        owner: true,
      },
    ],
  },
  {
    title: 'Plan and usage',
    rows: [
      {
        name: 'Plan and usage',
        purpose: "Your plan, what it includes and how much you've used",
        to: '/settings/plan',
        managers: true,
      },
    ],
  },
];

/** The Settings section's landing list (FEAT-024 ui-design); other rows link as they are built. */
export function SettingsPage() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const manager = me.data?.role === 'owner' || me.data?.role === 'admin';
  const visible = (r: Row) => (!r.managers || manager) && (!r.owner || me.data?.role === 'owner');
  return (
    <>
      <h1 className="page-title">Settings</h1>
      <div className="settings-groups">
        {GROUPS.filter((g) => g.rows.some(visible)).map((g) => (
          <section className="card settings-group" key={g.title} aria-label={g.title}>
            <h2 className="settings-group__title">{g.title}</h2>
            <ul className="settings-list">
              {g.rows.filter(visible).map((r) => (
                <li key={r.name}>
                  {r.to ? (
                    <Link className="settings-row" to={r.to}>
                      <span className="settings-row__text">
                        <span className="settings-row__name">{r.name}</span>
                        <span className="settings-row__purpose">{r.purpose}</span>
                      </span>
                      <span aria-hidden="true">›</span>
                    </Link>
                  ) : (
                    <div className="settings-row settings-row--soon">
                      <span className="settings-row__text">
                        <span className="settings-row__name">{r.name}</span>
                        <span>{r.purpose}</span>
                      </span>
                      <span className="settings-row__soon">Coming soon</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

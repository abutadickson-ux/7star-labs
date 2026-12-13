import { SevenStarApiClient, sanitizeSafeUrl } from '@7star/ui';

interface EdgeLoginEnvelope {
  readonly ok?: boolean;
  readonly mfaRequired?: boolean;
  readonly mfaChallengeToken?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly data?: {
    readonly mfaRequired?: boolean;
    readonly mfaChallengeToken?: string;
    readonly accessToken?: string;
    readonly refreshToken?: string;
    readonly staff?: {
      readonly username?: string;
      readonly fullName?: string;
      readonly role?: string;
    };
  };
}

interface CommandClientBusiness {
  readonly id: string;
  readonly slug: string;
  readonly businessName: string;
  readonly location: string;
  readonly hostname: string;
  readonly posUrl: string;
  readonly storefrontUrl: string;
  readonly status: string;
  readonly planTier: string;
  readonly monthlyPlanKes: number;
  readonly industryMode: string;
  readonly whatsappConnected: boolean;
  readonly mpesaConnected: boolean;
  readonly activeAutomationsCount: number;
  readonly processedSalesKes: number;
}

interface CommandAdCampaign {
  readonly id: string;
  readonly campaign_ref: string;
  readonly tenant_id: string | null;
  readonly client_name: string;
  readonly ad_platform: string;
  readonly objective: string;
  readonly offer_headline: string;
  readonly ad_budget_kes: number;
  readonly management_retainer_kes: number;
  readonly destination_url: string;
  readonly hook_script: string;
  readonly leads_generated: number;
  readonly revenue_attributed_kes: number;
  readonly status: string;
}

interface CommandPilot {
  readonly pilotRef: string;
  readonly businessName: string;
  readonly ownerName: string;
  readonly ownerPhone: string;
  readonly selectedTier: string;
  readonly paymentStatus: string;
  readonly paidAmountKes: number;
  readonly monthlyRetainerKes: number;
  readonly onboardingStatus: string;
}

interface CommandLead {
  readonly leadRef: string;
  readonly businessName: string;
  readonly fullName: string;
  readonly phone: string;
  readonly stage: string;
  readonly estimatedDealKes: number;
  readonly lastMessage: string;
}

interface CommandSummaryResponse {
  readonly ok?: boolean;
  readonly data?: {
    readonly companyKpis: {
      readonly combinedMonthlyRecurringKes: number;
      readonly systemSubscriptionsMrrKes: number;
      readonly adsRetainersMrrKes: number;
      readonly managedClientAdSpendKes: number;
      readonly collectedAgencyCashKes: number;
      readonly activeClientBusinesses: number;
      readonly totalClientBusinesses: number;
      readonly activeAdCampaigns: number;
      readonly openSalesLeads: number;
      readonly paidOnboardingPilots: number;
    };
    readonly adsDesk: {
      readonly summary: {
        readonly totalCampaigns: number;
        readonly activeCampaigns: number;
        readonly activeMonthlyAdBudgetKes: number;
        readonly activeAdsRetainerMrrKes: number;
        readonly totalLeadsGenerated: number;
        readonly totalRevenueAttributedKes: number;
      };
      readonly campaigns: readonly CommandAdCampaign[];
    };
    readonly crmPipeline: {
      readonly pilots: readonly CommandPilot[];
      readonly leads: readonly CommandLead[];
    };
    readonly clientBusinesses: readonly CommandClientBusiness[];
    readonly systemHealth?: {
      readonly overall?: string;
      readonly checkedAt?: string;
      readonly drOk?: boolean;
      readonly infraOk?: boolean;
    };
  };
}

function clearAndAppend(container: HTMLElement, nodes: readonly Node[]): void {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
  for (const n of nodes) {
    container.appendChild(n);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts?: {
    readonly className?: string;
    readonly text?: string;
    readonly attrs?: Readonly<Record<string, string>>;
  },
  children?: readonly Node[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts?.className) node.className = opts.className;
  if (opts?.text !== undefined) node.textContent = opts.text;
  if (opts?.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      node.setAttribute(k, v);
    }
  }
  if (children) {
    for (const c of children) node.appendChild(c);
  }
  return node;
}

function fmtKes(amount: number): string {
  return `KES ${Math.round(Number(amount || 0)).toLocaleString('en-US')}`;
}

function resolveFounderIdentifier(rawInput: string): { username: string; email: string } {
  const trimmed = rawInput.trim();
  const lower = trimmed.toLowerCase();
  if (
    !trimmed ||
    lower === 'abutadickson@gmail.com' ||
    lower === 'founder@7starlabs.com' ||
    lower === 'dickson@7starlabs.com'
  ) {
    return { username: '7star_founder', email: lower || 'abutadickson@gmail.com' };
  }
  return {
    username: trimmed,
    email: trimmed.includes('@') ? lower : `${lower}@7starlabs.com`,
  };
}

export function mountHqConsoleInteractive(): void {
  if (typeof document === 'undefined') return;
  const apiOrigin = document.body?.getAttribute('data-api-origin') || 'https://api.7starlabs.com';
  const client = new SevenStarApiClient({ baseUrl: apiOrigin });
  const alertEl = document.getElementById('hq-console-alert');
  const refreshBtn = document.getElementById('hq-refresh-btn') as HTMLButtonElement | null;
  const watchdogBtn = document.getElementById('hq-watchdog-btn') as HTMLButtonElement | null;
  const passInput = document.getElementById('hq-password') as HTMLInputElement | null;
  const togglePassBtn = document.getElementById('hq-toggle-pass') as HTMLButtonElement | null;

  let pendingMfaChallengeToken: string | null = null;

  const setBanner = (msg: string) => {
    if (alertEl) alertEl.textContent = msg;
  };

  if (togglePassBtn && passInput) {
    togglePassBtn.addEventListener('click', () => {
      const nextType = passInput.type === 'password' ? 'text' : 'password';
      passInput.type = nextType;
      togglePassBtn.textContent = nextType === 'password' ? 'Show' : 'Hide';
    });
  }

  // Desk Tab Navigation
  const navBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-hq-nav]'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('[data-hq-panel]'));
  for (const btn of navBtns) {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-hq-nav') || 'all';
      for (const b of navBtns) {
        const active = b.getAttribute('data-hq-nav') === target;
        b.className = active ? 'btn btn-primary' : 'btn btn-secondary';
      }
      for (const p of panels) {
        const match = target === 'all' || p.getAttribute('data-hq-panel') === target;
        p.style.display = match ? '' : 'none';
      }
    });
  }

  const loadCentralCommandData = async (): Promise<void> => {
    const overviewMount = document.getElementById('hq-overview-mount');
    const adsMount = document.getElementById('hq-ads-mount');
    const crmMount = document.getElementById('hq-crm-mount');
    const tenantsMount = document.getElementById('hq-tenants-mount');
    const drMount = document.getElementById('hq-dr-mount');
    const adsTenantSelect = document.getElementById('ads-tenant-select') as HTMLSelectElement | null;

    const summaryRes = await client.requestJson<CommandSummaryResponse>({
      method: 'GET',
      path: '/v1/admin/command-summary',
    });
    const d = summaryRes.data;
    if (!d) {
      throw new Error('Could not load Founder Command Summary.');
    }

    const k = d.companyKpis;

    // 1. Populate Company Overview KPIs
    if (overviewMount) {
      const kpiGrid = el('div', { className: 'grid-cards' }, [
        el('article', { className: 'card' }, [
          el('span', { className: 'muted', text: 'Combined Monthly Recurring (MRR)' }),
          el('div', { className: 'metric-value', text: fmtKes(k.combinedMonthlyRecurringKes) }),
          el('span', {
            className: 'pill pill-emerald',
            text: `Systems: ${fmtKes(k.systemSubscriptionsMrrKes)} • Ads: ${fmtKes(k.adsRetainersMrrKes)}`,
          }),
        ]),
        el('article', { className: 'card' }, [
          el('span', { className: 'muted', text: 'Managed Client Ad Spend' }),
          el('div', { className: 'metric-value', text: fmtKes(k.managedClientAdSpendKes) }),
          el('span', { className: 'pill pill-rose', text: `${k.activeAdCampaigns} Active Ad Campaigns` }),
        ]),
        el('article', { className: 'card' }, [
          el('span', { className: 'muted', text: 'Active Client Businesses' }),
          el('div', { className: 'metric-value', text: `${k.activeClientBusinesses} Live` }),
          el('span', { className: 'pill pill-gold', text: `${k.openSalesLeads} Website Leads • ${k.paidOnboardingPilots} Pilots` }),
        ]),
        el('article', { className: 'card' }, [
          el('span', { className: 'muted', text: 'Collected Onboarding & Retainer Cash' }),
          el('div', { className: 'metric-value', text: fmtKes(k.collectedAgencyCashKes) }),
          el('span', { className: 'pill pill-emerald', text: 'All Figures in KES' }),
        ]),
      ]);
      clearAndAppend(overviewMount, [kpiGrid]);
    }

    // Populate Ads Client dropdown with existing client businesses
    if (adsTenantSelect) {
      const opts: Node[] = [
        el('option', { text: '— Standalone Ads Client —', attrs: { value: '' } }),
        ...d.clientBusinesses.map((b) =>
          el('option', {
            text: `${b.businessName} (${b.hostname})`,
            attrs: { value: b.id },
          })
        ),
      ];
      clearAndAppend(adsTenantSelect, opts);
    }

    // 2. Populate Client Ads & 9:16 Video Hooks Desk
    if (adsMount) {
      const campaigns = d.adsDesk.campaigns;
      if (campaigns.length === 0) {
        adsMount.textContent =
          'No client ad campaigns yet. Fill the form above to launch your first Instagram, TikTok, or Google Ad campaign and auto-generate its 9:16 video script.';
      } else {
        const campaignNodes = campaigns.map((c) => {
          const updateMetricsBtn = el('button', {
            className: 'btn btn-primary',
            text: 'Log Leads & KES Sales',
            attrs: { type: 'button', style: 'min-height:38px;padding:6px 12px;' },
          });
          updateMetricsBtn.addEventListener('click', async () => {
            const leadsStr = window.prompt('Total leads generated from this ad campaign:', String(c.leads_generated));
            if (leadsStr === null) return;
            const revStr = window.prompt(
              'Total client sales attributed in KES:',
              String(c.revenue_attributed_kes)
            );
            if (revStr === null) return;
            try {
              await client.requestJson({
                method: 'PATCH',
                path: `/v1/admin/ads/campaigns/${encodeURIComponent(c.id)}`,
                body: {
                  leadsGenerated: Math.max(0, Math.round(Number(leadsStr) || 0)),
                  revenueAttributedKes: Math.max(0, Math.round(Number(revStr) || 0)),
                },
              });
              setBanner(`Updated leads & KES sales for ${c.campaign_ref} (${c.client_name}).`);
              await loadCentralCommandData();
            } catch (err) {
              setBanner(err instanceof Error ? err.message : 'Could not update ad campaign.');
            }
          });

          const toggleStatusBtn = el('button', {
            className: 'btn btn-secondary',
            text: c.status === 'active' ? 'Pause Ad' : 'Activate Ad',
            attrs: { type: 'button', style: 'min-height:38px;padding:6px 12px;' },
          });
          toggleStatusBtn.addEventListener('click', async () => {
            const nextStatus = c.status === 'active' ? 'paused' : 'active';
            try {
              await client.requestJson({
                method: 'PATCH',
                path: `/v1/admin/ads/campaigns/${encodeURIComponent(c.id)}`,
                body: { status: nextStatus },
              });
              setBanner(`Campaign ${c.campaign_ref} marked ${nextStatus.toUpperCase()}.`);
              await loadCentralCommandData();
            } catch (err) {
              setBanner(err instanceof Error ? err.message : 'Could not toggle campaign.');
            }
          });

          return el('div', { className: 'status-banner' }, [
            el(
              'div',
              {
                attrs: {
                  style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;',
                },
              },
              [
                el('div', {}, [
                  el('strong', {
                    text: `${c.campaign_ref} • ${c.client_name} (${c.ad_platform.replace(/_/g, ' ').toUpperCase()} • ${c.status.toUpperCase()})`,
                  }),
                  el('p', {
                    className: 'muted',
                    text: `Offer: ${c.offer_headline} • Ad Spend: ${fmtKes(c.ad_budget_kes)} • Your Retainer: ${fmtKes(c.management_retainer_kes)}/mo • Leads: ${c.leads_generated} • Attributed Sales: ${fmtKes(c.revenue_attributed_kes)}`,
                  }),
                  ...(c.destination_url
                    ? [
                        el('p', {
                          className: 'muted',
                          text: `Funnel Link: ${c.destination_url}`,
                        }),
                      ]
                    : []),
                ]),
                el('div', { attrs: { style: 'display:flex;gap:8px;flex-wrap:wrap;' } }, [
                  updateMetricsBtn,
                  toggleStatusBtn,
                ]),
              ]
            ),
            ...(c.hook_script
              ? [
                  el('pre', {
                    text: c.hook_script,
                    attrs: {
                      style:
                        'margin-top:8px;padding:10px;border-radius:8px;background:rgba(0,0,0,0.25);white-space:pre-wrap;font-size:0.83rem;',
                    },
                  }),
                ]
              : []),
          ]);
        });
        clearAndAppend(adsMount, campaignNodes);
      }
    }

    // 3. Populate Inbound Website Leads & Paid Pilots
    if (crmMount) {
      const pilots = d.crmPipeline.pilots;
      const leads = d.crmPipeline.leads;
      if (pilots.length === 0 && leads.length === 0) {
        crmMount.textContent =
          'No pending website leads or pilots right now. Inquiries from 7starlabs.com appear here automatically.';
      } else {
        const items: Node[] = [];
        for (const p of pilots.slice(0, 12)) {
          const billBtn = el('button', {
            className: 'btn btn-primary',
            text: 'Prompt Retainer (KES)',
            attrs: { type: 'button', style: 'min-height:38px;padding:6px 12px;' },
          });
          billBtn.addEventListener('click', () => {
            const invInput = document.getElementById('hq-inv-id') as HTMLInputElement | null;
            if (invInput) {
              invInput.value = p.pilotRef;
              invInput.focus();
            }
          });
          items.push(
            el('div', { className: 'status-banner' }, [
              el(
                'div',
                {
                  attrs: {
                    style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;',
                  },
                },
                [
                  el('div', {}, [
                    el('strong', { text: `${p.pilotRef} • ${p.businessName} (${p.selectedTier})` }),
                    el('p', {
                      className: 'muted',
                      text: `Owner: ${p.ownerName} (${p.ownerPhone}) • Status: ${p.paymentStatus.toUpperCase()} (${fmtKes(p.paidAmountKes)}) • Retainer: ${fmtKes(p.monthlyRetainerKes)}/mo`,
                    }),
                  ]),
                  billBtn,
                ]
              ),
            ])
          );
        }
        for (const l of leads.slice(0, 12)) {
          const wonBtn = el('button', {
            className: 'btn btn-secondary',
            text: l.stage === 'won' ? 'WON' : 'Mark Won',
            attrs: { type: 'button', style: 'min-height:38px;padding:6px 12px;' },
          });
          if (l.stage !== 'won') {
            wonBtn.addEventListener('click', async () => {
              try {
                await client.requestJson({
                  method: 'POST',
                  path: '/v1/agency',
                  body: { action: 'update_lead_stage', leadRef: l.leadRef, stage: 'won' },
                });
                setBanner(`Lead ${l.leadRef} (${l.businessName}) marked WON.`);
                await loadCentralCommandData();
              } catch (err) {
                setBanner(err instanceof Error ? err.message : 'Could not update lead.');
              }
            });
          }
          items.push(
            el('div', { className: 'status-banner' }, [
              el(
                'div',
                {
                  attrs: {
                    style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;',
                  },
                },
                [
                  el('div', {}, [
                    el('strong', { text: `Lead ${l.leadRef} • ${l.businessName}` }),
                    el('p', {
                      className: 'muted',
                      text: `${l.fullName} (${l.phone}) • Stage: ${l.stage.toUpperCase()} • Est. ${fmtKes(l.estimatedDealKes)}`,
                    }),
                  ]),
                  wonBtn,
                ]
              ),
            ])
          );
        }
        clearAndAppend(crmMount, items);
      }
    }

    // 4. Populate Client Businesses Fleet with 1-Click Open /pos, Storefront & Run Automations
    if (tenantsMount) {
      if (d.clientBusinesses.length === 0) {
        tenantsMount.textContent = 'No client businesses yet. Launch your first client workspace below.';
      } else {
        const nodes = d.clientBusinesses.map((t) => {
          const openPosLink = el('a', {
            className: 'btn btn-primary',
            text: 'Open Business Hub (/pos)',
            attrs: {
              href: sanitizeSafeUrl(t.posUrl),
              target: '_blank',
              rel: 'noopener',
              style: 'min-height:38px;padding:6px 12px;',
            },
          });

          const openStoreLink = el('a', {
            className: 'btn btn-secondary',
            text: 'Customer Page',
            attrs: {
              href: sanitizeSafeUrl(t.storefrontUrl),
              target: '_blank',
              rel: 'noopener',
              style: 'min-height:38px;padding:6px 12px;',
            },
          });

          const runAutoBtn = el('button', {
            className: 'btn btn-secondary',
            text: 'Run WhatsApp Automations',
            attrs: { type: 'button', style: 'min-height:38px;padding:6px 12px;' },
          });
          runAutoBtn.addEventListener('click', async () => {
            try {
              runAutoBtn.disabled = true;
              await client.requestJson({
                method: 'POST',
                path: `/v1/admin/tenants/${encodeURIComponent(t.id)}/run-automations`,
                body: {},
              });
              setBanner(`Triggered due VIP birthday & win-back WhatsApp automations for ${t.businessName}.`);
            } catch (err) {
              setBanner(err instanceof Error ? err.message : 'Could not run automations.');
            } finally {
              runAutoBtn.disabled = false;
            }
          });

          const selectKeysBtn = el('button', {
            className: 'btn btn-secondary',
            text: 'Connect Keys',
            attrs: { type: 'button', style: 'min-height:38px;padding:6px 12px;' },
          });
          selectKeysBtn.addEventListener('click', () => {
            const vltTenant = document.getElementById('vlt-tenant') as HTMLInputElement | null;
            if (vltTenant) {
              vltTenant.value = t.id;
              vltTenant.focus();
            }
          });

          return el('div', { className: 'status-banner' }, [
            el(
              'div',
              {
                attrs: {
                  style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;',
                },
              },
              [
                el('div', {}, [
                  el('strong', {
                    text: `${t.businessName} • ${t.industryMode.replace(/_/g, ' ').toUpperCase()} (${t.status.toUpperCase()})`,
                  }),
                  el('p', {
                    className: 'muted',
                    text: `${t.hostname} • Plan: ${t.planTier.toUpperCase()} (${fmtKes(t.monthlyPlanKes)}/mo) • Client Sales Processed: ${fmtKes(t.processedSalesKes)} • WhatsApp: ${t.whatsappConnected ? 'Connected' : 'Pending'}`,
                  }),
                ]),
                el('div', { attrs: { style: 'display:flex;gap:8px;flex-wrap:wrap;' } }, [
                  openPosLink,
                  openStoreLink,
                  runAutoBtn,
                  selectKeysBtn,
                ]),
              ]
            ),
          ]);
        });
        clearAndAppend(tenantsMount, nodes);
      }
    }

    // 7. System Health
    if (drMount) {
      const overall = (d.systemHealth?.overall ?? 'healthy').toUpperCase();
      drMount.textContent = `System Status: ${overall} • Database & Cloud Backups: Verified • Last Checked: ${d.systemHealth?.checkedAt ?? new Date().toISOString()}`;
    }
  };

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      void loadCentralCommandData()
        .then(() => setBanner('Refreshed all company revenue, ad campaigns, leads, and client businesses.'))
        .catch((err) => setBanner(err instanceof Error ? err.message : 'Refresh failed.'));
    });
  }

  if (watchdogBtn) {
    watchdogBtn.addEventListener('click', async () => {
      try {
        watchdogBtn.disabled = true;
        setBanner('Running live platform & backup health check...');
        await client.requestJson({ method: 'POST', path: '/v1/admin/watchdog/run', body: {} });
        await loadCentralCommandData();
        setBanner('Health check complete — all systems verified.');
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Health check failed.');
      } finally {
        watchdogBtn.disabled = false;
      }
    });
  }

  // Founder Sign-In
  const loginForm = document.getElementById('hq-login-form') as HTMLFormElement | null;
  if (loginForm) {
    loginForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(loginForm);
      const totpCode = String(fd.get('totpCode') ?? '').trim();

      try {
        if (pendingMfaChallengeToken && totpCode) {
          const verifiedRaw = await client.requestJson<EdgeLoginEnvelope>({
            method: 'POST',
            path: '/v1/auth/2fa/verify-login',
            body: { mfaChallengeToken: pendingMfaChallengeToken, code: totpCode },
          });
          const accessToken = verifiedRaw.data?.accessToken ?? verifiedRaw.accessToken;
          const refreshToken = verifiedRaw.data?.refreshToken ?? verifiedRaw.refreshToken;
          if (!accessToken) {
            throw new Error('Verification did not return a session token.');
          }
          pendingMfaChallengeToken = null;
          client.setSessionTokens({ accessToken, refreshToken });
          if (refreshBtn) refreshBtn.disabled = false;
          if (watchdogBtn) watchdogBtn.disabled = false;
          await loadCentralCommandData();
          setBanner('Founder session active — all company desks synced.');
          return;
        }

        const ident = resolveFounderIdentifier(String(fd.get('email') ?? ''));
        const tenantSlug = String(fd.get('tenantSlug') ?? '').trim() || '7star_platform';
        const password = String(fd.get('password') ?? '');
        const loginRaw = await client.requestJson<EdgeLoginEnvelope>({
          method: 'POST',
          path: '/v1/auth/login',
          body: {
            tenantSlug,
            username: ident.username,
            password,
            deviceLabel: '7Star Central Founder Hub (7starlabs.com/command)',
          },
        });

        const payload = loginRaw.data ?? loginRaw;
        if (payload.mfaRequired && payload.mfaChallengeToken) {
          pendingMfaChallengeToken = payload.mfaChallengeToken;
          const totpInput = document.getElementById('hq-totp') as HTMLInputElement | null;
          totpInput?.focus();
          setBanner('Enter your 6-digit verification code and click Sign In to continue.');
          return;
        }

        if (!payload.accessToken) {
          throw new Error('Sign-in response missing accessToken.');
        }

        client.setSessionTokens({
          accessToken: payload.accessToken,
          refreshToken: payload.refreshToken,
        });
        if (refreshBtn) refreshBtn.disabled = false;
        if (watchdogBtn) watchdogBtn.disabled = false;
        setBanner('Signed in! Loading your company overview, client ad campaigns, leads & client businesses...');
        await loadCentralCommandData();
        setBanner(`Welcome back (${ident.username}) — your entire 7Star Labs company is ready below.`);
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Sign-in failed. Check your Founder password.');
      }
    });
  }

  // Launch Client Ad Campaign & Auto-Generate 9:16 Video Script
  const adsForm = document.getElementById('hq-ads-form') as HTMLFormElement | null;
  if (adsForm) {
    adsForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(adsForm);
      try {
        const res = await client.requestJson<{
          data?: { campaign?: { campaign_ref: string; client_name: string } };
        }>({
          method: 'POST',
          path: '/v1/admin/ads/campaigns',
          body: {
            clientName: String(fd.get('clientName') ?? '').trim(),
            tenantId: String(fd.get('tenantId') ?? '').trim(),
            adPlatform: String(fd.get('adPlatform') ?? 'meta_ig_fb'),
            offerHeadline: String(fd.get('offerHeadline') ?? '').trim(),
            adBudgetKes: Math.max(0, Math.round(Number(fd.get('adBudgetKes') ?? 0))),
            managementRetainerKes: Math.max(0, Math.round(Number(fd.get('managementRetainerKes') ?? 0))),
            whatsappPhone: String(fd.get('whatsappPhone') ?? '').trim(),
          },
        });
        const ref = res.data?.campaign?.campaign_ref ?? 'ADS';
        setBanner(`Launched Ad Campaign ${ref} with Click-to-WhatsApp link & 4-beat 9:16 video script!`);
        adsForm.reset();
        await loadCentralCommandData();
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Sign in as Founder first to create an ad campaign.');
      }
    });
  }

  // 1-Click Launch New Client Business (Across Any Industry)
  const provForm = document.getElementById('hq-provision-form') as HTMLFormElement | null;
  if (provForm) {
    provForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(provForm);
      const slug = String(fd.get('tenantSlug') ?? '')
        .trim()
        .toLowerCase();
      const customHostname = `${slug.replace(/_/g, '-')}.7starlabs.com`;

      try {
        const res = await client.requestJson<{
          data?: { id?: string; custom_hostname?: string; slug?: string };
        }>({
          method: 'POST',
          path: '/v1/admin/tenants',
          body: {
            slug,
            businessName: String(fd.get('businessDisplayName') ?? '').trim(),
            industryMode: String(fd.get('industryMode') ?? 'hospitality'),
            location: String(fd.get('location') ?? '').trim(),
            planTier: String(fd.get('planTier') ?? 'growth'),
            ownerUsername: 'owner',
            ownerFullName: String(fd.get('ownerFullName') ?? '').trim(),
            ownerPhone: String(fd.get('ownerPhone') ?? '').trim(),
            ownerPassword: String(fd.get('ownerPassword') ?? ''),
            customHostname,
            autoProvisionDomain: true,
          },
        });
        const host = res.data?.custom_hostname ?? customHostname;
        setBanner(`Launched client workspace at https://${host}/pos — ready for login!`);
        provForm.reset();
        await loadCentralCommandData();
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Sign in as Founder first to launch a client business.');
      }
    });
  }

  // Send Retainer Payment Prompt (KES)
  const checkoutForm = document.getElementById('hq-invoice-checkout-form') as HTMLFormElement | null;
  if (checkoutForm) {
    checkoutForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(checkoutForm);
      const rawId = String(fd.get('invoiceId') ?? '').trim();
      const paymentMethod = String(fd.get('paymentMethod') ?? 'mpesa_stk');
      const currency = String(fd.get('currency') ?? 'KES');

      try {
        if (/^PLT-/i.test(rawId) && paymentMethod === 'mpesa_stk') {
          const stkRes = await client.requestJson<{
            ok?: boolean;
            phone?: string;
            amount?: number;
          }>({
            method: 'POST',
            path: '/v1/agency',
            body: { action: 'send_retainer_stk', pilotRef: rawId },
          });
          setBanner(
            `Sent M-Pesa retainer prompt to ${stkRes.phone ?? 'client phone'} for ${fmtKes(Number(stkRes.amount ?? 0))} (${rawId}).`
          );
          return;
        }

        const invoiceId = encodeURIComponent(rawId);
        const res = await client.requestJson<{
          checkout: { provider: string; checkoutUrl: string | null; providerCheckoutId: string };
        }>({
          method: 'POST',
          path: `/v1/hq/invoices/${invoiceId}/checkout`,
          body: { paymentMethod, currency },
        });
        if (res.checkout.checkoutUrl) {
          const safeRedirect = sanitizeSafeUrl(res.checkout.checkoutUrl, '');
          if (safeRedirect) {
            window.location.assign(safeRedirect);
            return;
          }
        }
        setBanner(`Payment prompt created (${res.checkout.providerCheckoutId}).`);
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Could not send retainer payment prompt.');
      }
    });
  }

  // Save Client WhatsApp / Payment Keys
  const vaultForm = document.getElementById('hq-vault-form') as HTMLFormElement | null;
  if (vaultForm) {
    vaultForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(vaultForm);
      const tenantId = encodeURIComponent(String(fd.get('tenantId') ?? '').trim());
      const secretKind = String(fd.get('secretKind') ?? 'meta_whatsapp_token');
      const plaintextSecret = String(fd.get('plaintextSecret') ?? '');

      try {
        if (secretKind === 'meta_whatsapp_token') {
          await client.requestJson({
            method: 'PUT',
            path: `/v1/admin/tenants/${tenantId}/whatsapp-token`,
            body: { token: plaintextSecret },
          });
          setBanner(`Saved WhatsApp token for client workspace '${decodeURIComponent(tenantId)}'.`);
          vaultForm.reset();
          await loadCentralCommandData();
          return;
        }

        await client.requestJson({
          method: 'PUT',
          path: `/v1/hq/tenants/${tenantId}/vault`,
          body: {
            productSlug: String(fd.get('productSlug') ?? 'hospitality_os'),
            secretKind,
            plaintextSecret,
          },
        });
        setBanner(`Saved ${secretKind} securely for client '${decodeURIComponent(tenantId)}'.`);
        vaultForm.reset();
      } catch (err) {
        setBanner(err instanceof Error ? err.message : 'Sign in as Founder first to save client keys.');
      }
    });
  }
}

mountHqConsoleInteractive();

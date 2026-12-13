import { CreateLeadDealSchema, PlanTierEnum, ProductSlugEnum } from '@7star/contracts';
import { SevenStarApiClient } from '@7star/ui';
import { computeEnterpriseRoiProjection } from './roiCalculator.ts';

export function mountHqSiteInteractive(): void {
  if (typeof document === 'undefined') return;
  const apiOrigin = document.body?.getAttribute('data-api-origin') || 'https://api.7starlabs.com';
  const client = new SevenStarApiClient({ baseUrl: apiOrigin });

  const roiForm = document.getElementById('hq-roi-form') as HTMLFormElement | null;
  const netEl = document.querySelector('[data-roi-net]');
  const paybackEl = document.querySelector('[data-roi-payback]');

  if (roiForm && netEl && paybackEl) {
    roiForm.addEventListener('input', () => {
      const fd = new FormData(roiForm);
      const prod = ProductSlugEnum.safeParse(fd.get('productSlug'));
      const tier = PlanTierEnum.safeParse(fd.get('planTier'));
      if (!prod.success || !tier.success) return;

      const out = computeEnterpriseRoiProjection({
        productSlug: prod.data,
        planTier: tier.data,
        monthlyGrossVolumeKes: Number(fd.get('monthlyGrossVolumeKes') ?? 0),
        currentLeakagePercent: Number(fd.get('currentLeakagePercent') ?? 0),
        monthlyWhatsAppInquiries: Number(fd.get('monthlyWhatsAppInquiries') ?? 0),
      });
      netEl.textContent = `KES ${out.netMonthlyGainKes.toLocaleString('en-US')}`;
      paybackEl.textContent = `${out.paybackDays} days`;
    });
  }

  const leadForm = document.getElementById('hq-lead-form') as HTMLFormElement | null;
  const statusBox = document.getElementById('hq-lead-status');
  const submitBtn = document.getElementById('lead-submit-btn') as HTMLButtonElement | null;

  if (leadForm && statusBox && submitBtn) {
    leadForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(leadForm);
      const rawEmail = String(fd.get('contactEmail') ?? '').trim();

      const parsed = CreateLeadDealSchema.safeParse({
        companyName: String(fd.get('companyName') ?? ''),
        contactName: String(fd.get('contactName') ?? ''),
        contactPhone: String(fd.get('contactPhone') ?? ''),
        ...(rawEmail ? { contactEmail: rawEmail } : {}),
        interestedProduct: String(fd.get('interestedProduct') ?? 'hospitality_os'),
        targetTier: String(fd.get('targetTier') ?? 'growth'),
        notes: String(fd.get('notes') ?? ''),
      });

      if (!parsed.success) {
        statusBox.textContent = parsed.error.issues[0]?.message ?? 'Please check your details and try again.';
        return;
      }

      submitBtn.disabled = true;
      statusBox.textContent = 'Sending your request to 7Star Labs...';

      try {
        await client.requestJson({
          method: 'POST',
          path: '/v1/agency/leads',
          body: {
            fullName: parsed.data.contactName,
            phone: parsed.data.contactPhone,
            businessName: parsed.data.companyName,
            industry: parsed.data.interestedProduct,
            message: `[${parsed.data.interestedProduct} • ${parsed.data.targetTier}] ${parsed.data.notes || 'Requested from 7starlabs.com'}`,
            source: '7starlabs_flagship',
          },
        });
        statusBox.textContent = `Thank you! Your request for ${parsed.data.companyName} is confirmed. We will reach out on WhatsApp (${parsed.data.contactPhone}).`;
        leadForm.reset();
      } catch (err) {
        statusBox.textContent = err instanceof Error ? err.message : 'Unable to send right now. Please try again.';
      } finally {
        submitBtn.disabled = false;
      }
    });
  }
}

mountHqSiteInteractive();

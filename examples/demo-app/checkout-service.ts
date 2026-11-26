import { Flagsmith } from '@flagsmith/nodejs';

export interface OrderItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
}

export interface UserContext {
  id: string;
  region: string;
  tier: string;
  sessionToken?: string;
}

export interface CheckoutResult {
  orderId: string;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  appliedFlags: Record<string, boolean>;
}

/**
 * Enterprise Checkout Service.
 * Demonstrates a feature-flag-dependent incident where a legacy fallback path fails in production.
 */
export class CheckoutService {
  private flagsmith: Flagsmith;

  constructor(apiUrl?: string, environmentKey?: string) {
    this.flagsmith = new Flagsmith({
      apiUrl: apiUrl || process.env.FLAGSMITH_API_URL || 'http://localhost:8000/api/v1/',
      environmentKey: environmentKey || process.env.FLAGSMITH_ENVIRONMENT_KEY || 'local_test_key',
    });
  }

  async processCheckout(items: OrderItem[], user: UserContext, bugFixed: boolean = false): Promise<CheckoutResult> {
    // 1. Evaluate flags for this specific user identity
    const flags = await this.flagsmith.getIdentityFlags(user.id, {
      region: user.region,
      tier: user.tier,
    });

    const isDynamicPricing = flags.isFeatureEnabled('dynamic_pricing');
    const isCheckoutV2 = flags.isFeatureEnabled('checkout_v2');
    const isLegacyTax = flags.isFeatureEnabled('legacy_tax_calculator');
    const tierDiscountConfig = flags.getFeatureValue('tier_discount');

    const subtotal = items.reduce((acc, item) => acc + item.price * item.quantity, 0);

    // 2. Discount Calculation
    let discount = 0;
    if (isDynamicPricing && tierDiscountConfig) {
      try {
        const discounts = typeof tierDiscountConfig === 'string' ? JSON.parse(tierDiscountConfig) : tierDiscountConfig;
        const rate = discounts[user.tier] || 0;
        discount = subtotal * rate;
      } catch {
        discount = 0;
      }
    }

    // 3. Tax Calculation (Incident Trigger!)
    let tax = 0;
    if (isLegacyTax) {
      // Legacy flat tax
      tax = (subtotal - discount) * 0.08;
    } else {
      // Modern regional tax engine
      if (user.region === 'EU') {
        if (!bugFixed) {
          // The Bug: Expects 'vat_config' remote config or crashes
          const vatConfig = flags.getFeatureValue('vat_config');
          if (!vatConfig) {
            throw new Error(
              `[CheckoutService Fatal] Missing EU VAT configuration for non-legacy tax engine in region '${user.region}'!`
            );
          }
          tax = (subtotal - discount) * 0.20;
        } else {
          // The Fix: Safe fallback default of 20% standard VAT when remote config is pending rollout
          tax = (subtotal - discount) * 0.20;
        }
      } else {
        tax = (subtotal - discount) * 0.07;
      }
    }

    const total = subtotal - discount + tax;

    return {
      orderId: `ord_${Date.now()}`,
      subtotal,
      discount,
      tax,
      total,
      appliedFlags: {
        dynamic_pricing: isDynamicPricing,
        checkout_v2: isCheckoutV2,
        legacy_tax_calculator: isLegacyTax,
      },
    };
  }
}

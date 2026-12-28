import React from 'react';
import { ArrowLeft, Mail, Shield, FileText, LifeBuoy } from 'lucide-react';

type LegalKind = 'terms' | 'privacy' | 'contact';

interface LegalPageProps {
  kind: LegalKind;
  onBack: () => void;
}

const CONTENT: Record<
  LegalKind,
  { title: string; eyebrow: string; intro: string; sections: { heading: string; body: string[] }[] }
> = {
  terms: {
    title: 'Terms of Service',
    eyebrow: 'Legal',
    intro:
      'These terms govern use of the GrailRip platform and storefronts operated on it. By creating an account or using a storefront, you agree to these terms.',
    sections: [
      {
        heading: 'Platform service',
        body: [
          'GrailRip provides software for operating branded trading-card pack-rip storefronts, including pricing, checkout, vault management, and fulfillment workflows.',
          'Store operators are responsible for their storefront configuration, offers, customer communications, and compliance with applicable laws in the jurisdictions where they operate.',
        ],
      },
      {
        heading: 'Accounts and security',
        body: [
          'You must provide accurate account information and keep credentials secure. You are responsible for activity under your account.',
          'We may suspend access for abuse, fraud, security risk, or non-payment.',
        ],
      },
      {
        heading: 'Payments and fees',
        body: [
          'Subscription fees, platform commissions, and payment processing fees are disclosed in the merchant dashboard and pricing page. Stripe-powered charges are also subject to Stripe terms.',
          'Collectors are charged the storefront pack price shown before purchase. Buybacks and withdrawals are subject to verification, available balance, and payout rules shown in the product.',
        ],
      },
      {
        heading: 'Physical fulfillment',
        body: [
          'Physical card fulfillment is available only for eligible pulls and verified shipping addresses. Delivery times, carrier handling, and sourcing availability may vary.',
        ],
      },
      {
        heading: 'Acceptable use',
        body: [
          'You may not use the service for unlawful activity, fraud, chargeback abuse, infringement, or attempts to bypass security, solvency, or access controls.',
        ],
      },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    eyebrow: 'Legal',
    intro:
      'This policy describes how GrailRip handles data when you use the platform or a storefront powered by GrailRip.',
    sections: [
      {
        heading: 'Information we collect',
        body: [
          'Account data such as email, display name, and authentication credentials (stored as salted password hashes).',
          'Transaction and operations data such as pulls, vault state, withdrawals, shipments, and store configuration.',
          'Shipping and verification details you provide for fulfillment or KYC review.',
        ],
      },
      {
        heading: 'Payments',
        body: [
          'Payments are processed by Stripe. Card numbers and sensitive payment details are handled by Stripe, not stored in GrailRip application tables.',
        ],
      },
      {
        heading: 'How we use data',
        body: [
          'To operate storefronts, authenticate users, process payments and payouts, prevent abuse, maintain solvency controls, and fulfill physical shipments.',
          'To provide support, security monitoring, and service diagnostics.',
        ],
      },
      {
        heading: 'Cookies and sessions',
        body: [
          'GrailRip uses HttpOnly session cookies to keep you signed in. These cookies are required for authenticated account features.',
        ],
      },
      {
        heading: 'Data requests',
        body: [
          'For access, correction, or deletion requests, contact support. Store operators may also have obligations to their own customers under applicable privacy laws.',
        ],
      },
    ],
  },
  contact: {
    title: 'Contact & Support',
    eyebrow: 'Support',
    intro:
      'Need help launching a storefront, configuring payments, or reviewing an account issue? Reach the team below.',
    sections: [
      {
        heading: 'Sales',
        body: [
          'For pricing, custom plans, or a product walkthrough, email sales@grailrip.com. Include your expected volume, games/sets, and whether you need a custom domain.',
        ],
      },
      {
        heading: 'Support',
        body: [
          'For account, payout, or fulfillment help, email support@grailrip.com with your account email and relevant order/shipment ID.',
        ],
      },
      {
        heading: 'Security',
        body: [
          'To report a security issue, email security@grailrip.com with reproduction details. Please do not post sensitive reports publicly.',
        ],
      },
    ],
  },
};

const ICONS: Record<LegalKind, React.ReactNode> = {
  terms: <FileText className="w-5 h-5 text-rose-400" />,
  privacy: <Shield className="w-5 h-5 text-rose-400" />,
  contact: <LifeBuoy className="w-5 h-5 text-rose-400" />,
};

export const LegalPage: React.FC<LegalPageProps> = ({ kind, onBack }) => {
  const content = CONTENT[kind];
  return (
    <div className="min-h-screen bg-[#0d0a12] text-[#faf5ff]">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 sm:py-16">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm text-slate-400 hover:text-slate-200 transition-colors mb-8"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to GrailRip
        </button>

        <div className="space-y-4 mb-10">
          <p className="text-sm font-medium text-rose-400 flex items-center gap-2">
            {ICONS[kind]}
            {content.eyebrow}
          </p>
          <h1 className="font-display font-bold text-3xl sm:text-4xl text-slate-50 tracking-tight">
            {content.title}
          </h1>
          <p className="text-sm sm:text-base text-slate-400 leading-relaxed max-w-3xl">
            {content.intro}
          </p>
        </div>

        <div className="space-y-6">
          {content.sections.map((section) => (
            <section
              key={section.heading}
              className="bg-[#111622] border border-slate-800 rounded-xl p-6 sm:p-7"
            >
              <h2 className="font-display font-semibold text-lg text-slate-100 mb-3">
                {section.heading}
              </h2>
              <div className="space-y-3">
                {section.body.map((para) => (
                  <p key={para} className="text-sm text-slate-400 leading-relaxed">
                    {para}
                  </p>
                ))}
              </div>
            </section>
          ))}
        </div>

        {kind === 'contact' && (
          <div className="mt-8 bg-[#111622] border border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <p className="font-medium text-slate-100">Ready to launch?</p>
              <p className="text-sm text-slate-400 mt-1">
                We can help you configure pricing, branding, and payouts.
              </p>
            </div>
            <a
              href="mailto:sales@grailrip.com?subject=GrailRip%20storefront%20demo"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-sm font-semibold text-white transition-colors whitespace-nowrap"
            >
              <Mail className="w-4 h-4" />
              Email sales
            </a>
          </div>
        )}

        <p className="mt-10 text-xs text-slate-500">
          Last updated: December 2026. This page is general product information and not legal advice.
        </p>
      </div>
    </div>
  );
};

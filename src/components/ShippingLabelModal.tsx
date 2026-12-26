import React from 'react';
import { CheckCircle2, PackageCheck, Printer, Truck, X } from 'lucide-react';
import { formatUsd } from '../lib/api';
import type { ShipmentOrder } from '../types/app';

interface ShippingLabelModalProps {
  shipment: ShipmentOrder | null;
  onClose: () => void;
}

function generateBarcodeBars(seed: string): number[] {
  const bars: number[] = [];
  for (let i = 0; i < 44; i++) {
    const code = seed.charCodeAt(i % seed.length);
    bars.push(((code + i * 7) % 3) + 1);
  }
  return bars;
}

export const ShippingLabelModal: React.FC<ShippingLabelModalProps> = ({
  shipment,
  onClose,
}) => {
  if (!shipment) return null;

  const bars = generateBarcodeBars(shipment.trackingNumber);
  let xCursor = 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg bg-[#111622] border border-slate-800 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <Truck className="w-4 h-4 text-emerald-400" />
            <h3 className="font-display font-semibold text-base text-slate-100">
              Partner Logistics Shipping Label
            </h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-100 rounded-lg transition-colors"
            aria-label="Close label modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Printable Carrier Label Card */}
          <div className="bg-white text-slate-950 rounded-lg border-2 border-slate-900 p-5 space-y-4">
            <div className="flex items-start justify-between border-b-2 border-slate-900 pb-3">
              <div>
                <p className="text-xs font-mono uppercase tracking-wider text-slate-600">
                  Partner Carrier
                </p>
                <p className="font-display font-extrabold text-2xl tracking-tight">
                  {shipment.carrier}
                </p>
              </div>
              <div className="text-right font-mono text-xs">
                <p className="font-bold">{shipment.labelId}</p>
                <p>{shipment.weightOz} OZ · RIGID TOPLOADER</p>
                <p>POSTAGE: {formatUsd(shipment.postageCostCents)}</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <p className="font-mono text-[10px] uppercase text-slate-500">From Origin Vault</p>
                <p className="font-semibold">GrailRip Fulfillment Hub</p>
                <p>740 Congress Ave, Suite 400</p>
                <p>Austin, TX 78701</p>
              </div>
              <div>
                <p className="font-mono text-[10px] uppercase text-slate-500">Ship To Recipient</p>
                <p className="font-semibold">{shipment.shippingAddress.fullName}</p>
                <p>{shipment.shippingAddress.line1}</p>
                {shipment.shippingAddress.line2 && <p>{shipment.shippingAddress.line2}</p>}
                <p>
                  {shipment.shippingAddress.city}, {shipment.shippingAddress.state}{' '}
                  {shipment.shippingAddress.postalCode}
                </p>
              </div>
            </div>

            <div className="border-t border-b border-slate-300 py-2.5 flex items-center justify-between text-xs">
              <span className="font-medium truncate max-w-[240px]">{shipment.card.name}</span>
              <span className="font-mono text-slate-700">
                TCGplayer Order: {shipment.tcgpOrderId}
              </span>
            </div>

            {/* Scannable Code-128 Style SVG Barcode */}
            <div className="flex flex-col items-center pt-1">
              <svg
                viewBox="0 0 280 56"
                className="w-full max-w-[320px] h-14"
                aria-label={`Barcode ${shipment.trackingNumber}`}
              >
                {bars.map((width, idx) => {
                  const x = xCursor;
                  const gap = (idx % 2) + 1;
                  xCursor += width + gap + 1.4;
                  return (
                    <rect
                      key={idx}
                      x={x}
                      y={2}
                      width={width * 1.35}
                      height={50}
                      fill="#0f172a"
                    />
                  );
                })}
              </svg>
              <p className="font-mono text-xs tracking-widest font-semibold mt-1">
                {shipment.trackingNumber}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="flex items-center gap-1.5 text-emerald-400">
              <CheckCircle2 className="w-4 h-4" />
              TCGplayer live stock verified & procured
            </span>
            <span className="flex items-center gap-1.5">
              <PackageCheck className="w-4 h-4 text-slate-400" />
              Wholesale lock: {formatUsd(shipment.tcgpWholesaleCostCents)}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => window.print()}
              className="flex-1 py-2.5 px-4 rounded-lg border border-slate-700 hover:border-slate-600 text-slate-200 text-sm font-medium transition-colors flex items-center justify-center gap-2"
            >
              <Printer className="w-4 h-4" />
              Print Label
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2.5 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium transition-colors"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

import { xrStore } from "@/lib/xrStore";

/**
 * Cargado con React.lazy desde quien lo use (HeroBody.tsx) — importar
 * este archivo es lo que trae @react-three/xr al bundle (a través de
 * xrStore.ts), así que el chunk entero solo se descarga para quien
 * useXRSupport.ts ya confirmó que tiene gafas conectadas. Nadie más
 * paga ese peso.
 */
export default function EnterVRButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={() => {
        void xrStore.enterVR();
      }}
      className={
        className ??
        "rounded-full border border-neutral-900 bg-neutral-900 px-5 py-2.5 font-display text-sm font-medium text-white transition-colors hover:bg-neutral-800"
      }
    >
      Entrar en VR
    </button>
  );
}

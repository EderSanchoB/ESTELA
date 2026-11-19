import { useEffect, useState } from "react";

type NavigatorWithXR = Navigator & {
  xr?: { isSessionSupported(mode: string): Promise<boolean> };
};

/**
 * true solo si el navegador reporta soporte real para una sesión VR
 * inmersiva ahora mismo (PC con gafas conectadas, o el navegador de
 * unas gafas standalone) — false en cualquier celular o PC sin gafas,
 * que es la gran mayoría de quienes visitan el sitio.
 *
 * A propósito NO importa nada de three.js/@react-three/xr: llamar
 * este hook desde cualquier componente (incluso uno que se monta
 * siempre, como HeroBody) es gratis — la detección usa solo la API
 * nativa `navigator.xr` del navegador. Lo pesado (el store, el
 * Canvas, la escena 3D) se carga aparte y solo cuando esto da `true`
 * — ver EnterVRButton.tsx y HomeXRScene.tsx, ambos con React.lazy.
 */
export function useXRSupport(): boolean {
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const nav = navigator as NavigatorWithXR;

    nav.xr
      ?.isSessionSupported("immersive-vr")
      .then((ok) => {
        if (!cancelled) setSupported(ok);
      })
      .catch(() => {
        // Sin soporte real, o el navegador rechazó la consulta — se
        // queda en "no soportado", que ya es el estado inicial.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return supported;
}

import { createXRStore } from "@react-three/xr";

/**
 * Un solo store de WebXR, compartido por toda la experiencia VR del
 * sitio (Home, Workflows, lo que siga) — @react-three/xr recomienda
 * crearlo una sola vez, a nivel de módulo, no uno por componente ni
 * uno por página. Vive en su propio archivo chiquito para que
 * cualquier pieza VR (el botón "Entrar en VR", la escena de Home...)
 * pueda importar el MISMO store sin arriesgarse a crear dos sesiones
 * en paralelo.
 *
 * Este archivo solo se carga cuando algo que SÍ necesita VR lo
 * importa (ver useXRSupport.ts + EnterVRButton.tsx, cargados con
 * React.lazy) — importarlo es lo que trae @react-three/xr al bundle,
 * así que nunca debe importarse desde código que corre siempre.
 */
export const xrStore = createXRStore();

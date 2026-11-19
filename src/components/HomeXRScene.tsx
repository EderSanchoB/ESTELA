import { Suspense, useMemo, useRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { XR, useXRInputSourceState } from "@react-three/xr";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { xrStore } from "@/lib/xrStore";
import { withBase } from "@/lib/withBase";

// Mismo archivo que PointCloudModel.tsx (la versión 2D de la
// portada) — el navegador ya lo tiene en caché de la primera carga,
// así que reutilizarlo acá no pesa una segunda descarga real.
const MODEL_URL = withBase("/models/arq-nube-puntos.glb");

const POINT_SIZE = 0.012;
const POINT_COLOR = "#1a1a1a";
const POINT_OPACITY = 0.88;

// A diferencia de PointCloudModel.tsx (TARGET_MAX_DIM=3.6, pensado
// para llenar un canvas de pantalla), acá la unidad es METROS REALES
// dentro de las gafas — 1.4 es un modelo que cabe cómodo para
// caminar alrededor sin sentirse ni diminuto ni más grande que un
// cuarto.
const TARGET_MAX_DIM = 1.4;
// Dónde flota el modelo respecto al punto donde arrancó la sesión:
// a la altura de los ojos (~1.4m) y 2m al frente, para que se vea de
// cuerpo entero sin tener que levantar la vista.
const MODEL_POSITION: [number, number, number] = [0, 1.4, -2];

// Eder: "que pueda darle vuelta con el joystick de izquierda a
// derecha" — zona muerta para que un joystick físico que no vuelve
// exacto a 0 no haga girar el modelo solo, y velocidad de giro en
// radianes/segundo a inclinación máxima (gira como una perilla
// mientras se mantiene inclinado, no "arrastra" el modelo).
const THUMBSTICK_DEADZONE = 0.15;
const ROTATION_SPEED = 1.6;

function BuildingPointCloud() {
  const group = useRef<THREE.Group>(null);
  const { scene } = useGLTF(MODEL_URL);

  // Recentrado + normalizado de escala — misma lógica que
  // PointCloudModel.tsx, ver ese archivo para el porqué de cada paso.
  const model = useMemo(() => {
    const cloned = scene.clone(true);

    cloned.traverse((child) => {
      if (child instanceof THREE.Points) {
        child.material = new THREE.PointsMaterial({
          color: new THREE.Color(POINT_COLOR),
          size: POINT_SIZE,
          sizeAttenuation: true,
          transparent: true,
          opacity: POINT_OPACITY,
          depthWrite: false,
        });
      }
    });

    const box = new THREE.Box3().setFromObject(cloned);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    cloned.position.sub(center);
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    cloned.scale.setScalar(TARGET_MAX_DIM / maxDim);

    return cloned;
  }, [scene]);

  // El estado del gamepad se actualiza "in place" cada frame (no
  // dispara re-render de React) — por eso se lee acá adentro, en
  // useFrame, y no con useState. Se prueba el control derecho primero
  // y se cae al izquierdo si no hay derecho conectado, para que
  // funcione sin importar en qué mano Eder tenga el joystick.
  const controllerRight = useXRInputSourceState("controller", "right");
  const controllerLeft = useXRInputSourceState("controller", "left");

  useFrame((_, delta) => {
    const g = group.current;
    if (!g) return;
    const thumbstick =
      controllerRight?.gamepad["xr-standard-thumbstick"] ??
      controllerLeft?.gamepad["xr-standard-thumbstick"];
    const x = thumbstick?.xAxis ?? 0;
    if (Math.abs(x) > THUMBSTICK_DEADZONE) {
      g.rotation.y += x * ROTATION_SPEED * delta;
    }
  });

  return (
    <group ref={group} position={MODEL_POSITION}>
      <primitive object={model} />
    </group>
  );
}

/**
 * Escena VR dedicada de Home — separada de PointCloudModel.tsx (el
 * canvas chiquito de la portada 2D, que sigue exactamente igual para
 * quien NO tiene gafas). Se monta una sola vez al fondo de Home.tsx,
 * invisible (fixed, detrás de todo, sin eventos de puntero) mientras
 * no hay sesión activa — el botón "Entrar en VR" de HeroBody.tsx
 * solo llama a xrStore.enterVR(), no sabe nada de esta escena.
 *
 * Una vez que la sesión inmersiva arranca, las gafas renderizan ESTO
 * a pantalla completa sin importar el tamaño/posición del canvas en
 * la página 2D — por eso no hace falta ocultar el resto de la página
 * (footer incluido, ver pedido de Eder): el navegador deja de dibujar
 * el DOM plano en el visor apenas empieza la sesión, solo muestra lo
 * que sale de este Canvas.
 */
export default function HomeXRScene() {
  return (
    <Canvas
      // frameloop="demand": fuera de una sesión XR no hay animación
      // que justifique redibujar en bucle (el modelo solo gira por
      // joystick, que no existe sin sesión) — ahorra batería/CPU a
      // cualquiera que tenga gafas conectadas pero no haya entrado
      // todavía. React Three Fiber fuerza render continuo igual
      // mientras gl.xr.isPresenting es true, así que esto no afecta
      // en nada la fluidez DENTRO de la sesión.
      frameloop="demand"
      style={{ position: "fixed", inset: 0, zIndex: -1, pointerEvents: "none" }}
      gl={{ antialias: true }}
    >
      <XR store={xrStore}>
        {/* Fondo blanco total en la sesión inmersiva — sin esto, al no
            haber "cielo" ni geometría de fondo, las gafas mostrarían
            negro (el clear color por defecto de WebGL) en vez del
            blanco que pidió Eder. */}
        <color attach="background" args={["white"]} />
        <Suspense fallback={null}>
          <BuildingPointCloud />
        </Suspense>
      </XR>
    </Canvas>
  );
}

useGLTF.preload(MODEL_URL);

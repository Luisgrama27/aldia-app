// Avisos en el dispositivo (notificaciones push) con Firebase Cloud Messaging.
// Cada dispositivo guarda su "token" en Firestore (colección "push"); una función diaria en Vercel
// revisa los productos y envía un resumen a los dispositivos activados.
import { app, db } from "./firebase";
import { doc, setDoc, updateDoc, arrayUnion, arrayRemove } from "firebase/firestore";

// Clave pública VAPID de Firebase (Cloud Messaging, Certificados push web)
const VAPID_KEY = "BEBCLbeJO_WCP6rLWe0evAaP0zUSomGz0SorKR0HIr_IEzwBVnneawsZU6208M1M3haOh3CN_yRWGZScl6ZHEwg";

const clave = (uid) => `push_${uid}`;

// 'no-soportado' | 'bloqueado' | 'activo' | 'inactivo'
export async function estadoPush(uid) {
  try {
    if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) return "no-soportado";
    const { isSupported } = await import("firebase/messaging");
    if (!(await isSupported())) return "no-soportado";
    if (Notification.permission === "denied") return "bloqueado";
    const marcado = localStorage.getItem(clave(uid)) === "1";
    return marcado && Notification.permission === "granted" ? "activo" : "inactivo";
  } catch {
    return "no-soportado";
  }
}

// Devuelve el estado resultante
export async function activarPush(uid, nombre) {
  const permiso = await Notification.requestPermission();
  if (permiso !== "granted") return permiso === "denied" ? "bloqueado" : "inactivo";
  const { getMessaging, getToken } = await import("firebase/messaging");
  const registro = await navigator.serviceWorker.ready;
  const token = await getToken(getMessaging(app), { vapidKey: VAPID_KEY, serviceWorkerRegistration: registro });
  if (!token) throw new Error("sin token");
  await setDoc(doc(db, "push", uid), {
    activo: true,
    tokens: arrayUnion(token),
    nombre: String(nombre || "").slice(0, 80),
    actualizado: new Date().toISOString(),
  }, { merge: true });
  try { localStorage.setItem(clave(uid), "1"); } catch { /* sin almacenamiento */ }
  return "activo";
}

export async function desactivarPush(uid) {
  try {
    const { getMessaging, getToken, deleteToken } = await import("firebase/messaging");
    const registro = await navigator.serviceWorker.ready;
    const mensajeria = getMessaging(app);
    let token = "";
    try { token = await getToken(mensajeria, { vapidKey: VAPID_KEY, serviceWorkerRegistration: registro }); } catch { /* sin token */ }
    if (token) {
      await updateDoc(doc(db, "push", uid), { tokens: arrayRemove(token), actualizado: new Date().toISOString() });
      await deleteToken(mensajeria);
    }
  } finally {
    try { localStorage.removeItem(clave(uid)); } catch { /* sin almacenamiento */ }
  }
  return "inactivo";
}
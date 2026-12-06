import { useState, useEffect, useRef, lazy, Suspense } from "react";
import { auth, db, limpiarDatosLocales } from "./firebase";
import LegalVista, { SOPORTE_EMAIL } from "./Legal";
import { ArtCat } from "./ilustraciones";
import { useHogar, HogarVista } from "./Hogar";
import { estadoPush, activarPush, desactivarPush } from "./notificaciones";
import { onAuthStateChanged, signOut, updateProfile, sendPasswordResetEmail, deleteUser, reauthenticateWithCredential, reauthenticateWithPopup, EmailAuthProvider, GoogleAuthProvider, FacebookAuthProvider, OAuthProvider } from "firebase/auth";
import { collection, addDoc, updateDoc, deleteDoc, doc, onSnapshot, query, where, writeBatch, getDocs, limit, setDoc, Timestamp } from "firebase/firestore";
import emailjs from "@emailjs/browser";
import Login from "./Login";
// El escáner (librería pesada) se descarga solo cuando se toca la cámara
const Scanner = lazy(() => import("./Scanner"));
import { recordarProducto } from "./productos";
import { fechaLegible } from "./fechas";
import { sugerirRecetas } from "./recetas";
import "./index.css";

const EMAILJS_SERVICE = "service_vi35bf4";
const EMAILJS_TEMPLATE = "template_ndvpdby";
const EMAILJS_KEY = "rt3CGRFqu1i6H69tO";

const APP_VERSION = "1.0.0";
// Cambia estos datos por los reales de tu soporte (el WhatsApp va con código de país, sin + ni espacios: 573001234567)
const SOPORTE_WHATSAPP = "";

// Tema: "auto" sigue al teléfono; "claro" y "oscuro" lo fuerzan. "Aurora" es el modo oscuro con fondo y tarjetas de cristal
// (se guarda como tema oscuro más un estilo aparte, así la pantalla de carga ya sale oscura).
const TEMA_KEY = "tema_app";
const ESTILO_KEY = "estilo_app";
function aplicarTema(t,estilo){
  const el = document.documentElement;
  if(t==='claro'||t==='oscuro') el.dataset.tema = t;
  else delete el.dataset.tema;
  if(t==='oscuro'&&estilo==='aurora') el.dataset.estilo = 'aurora';
  else delete el.dataset.estilo;
  // La barra superior del teléfono usa theme-color: se ajusta al tema elegido (en "auto" vuelve a seguir al teléfono)
  try{
    document.querySelectorAll('meta[name="theme-color"]').forEach(m=>{
      if(m.dataset.fijo) m.remove();
    });
    if(t==='claro'||t==='oscuro'){
      const m=document.createElement('meta');
      m.name='theme-color'; m.content=t==='oscuro'?(estilo==='aurora'?'#0b1210':'#0e0f11'):'#f4f5f6'; m.dataset.fijo='1';
      document.head.appendChild(m);
      document.querySelectorAll('meta[name="theme-color"]:not([data-fijo])').forEach(x=>x.setAttribute('media','not all'));
    }else{
      document.querySelectorAll('meta[name="theme-color"]').forEach((x,i)=>{
        x.setAttribute('media',x.getAttribute('content')==='#0e0f11'?'(prefers-color-scheme: dark)':'(prefers-color-scheme: light)');
      });
    }
  }catch(e){}
}
try{ aplicarTema(localStorage.getItem(TEMA_KEY)||'auto',localStorage.getItem(ESTILO_KEY)); }catch(e){}

const CATS = [
  'Lácteos','Carnes','Pescados y mariscos','Frutas y verduras','Granos y cereales',
  'Panadería y repostería','Congelados','Enlatados','Salsas y condimentos','Snacks y dulces',
  'Bebidas','Medicamentos','Cuidado personal','Limpieza','Bebé','Mascotas','Otro'
];

// Muestra solo primer nombre y primer apellido: 4 o más palabras → 1.ª y 3.ª; 2 o 3 → 1.ª y 2.ª
function nombreVisible(n){
  const p=(n||'').trim().split(/\s+/).filter(Boolean);
  if(p.length<=1)return p[0]||'';
  return p.length>=4?`${p[0]} ${p[2]}`:`${p[0]} ${p[1]}`;
}

function getSaludo(){
  const h = new Date().getHours();
  if(h<12) return 'Buenos días';
  if(h<18) return 'Buenas tardes';
  return 'Buenas noches';
}

function daysUntil(dateStr){
  const d = new Date(dateStr+'T12:00:00');
  d.setHours(0,0,0,0);
  const hoy = new Date();
  hoy.setHours(0,0,0,0);
  return Math.round((d-hoy)/86400000);
}

function fechaEn(n){
  const d = new Date();
  d.setDate(d.getDate()+n);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

function fechaEnMeses(n){
  const d = new Date();
  const dia = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth()+n);
  d.setDate(Math.min(dia, new Date(d.getFullYear(), d.getMonth()+1, 0).getDate()));
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

// Días de anticipación sugeridos según lo que dura cada tipo de producto
const ALERTAS_CAT = {
  'Lácteos':7,'Carnes':3,'Pescados y mariscos':3,'Frutas y verduras':7,'Granos y cereales':30,
  'Panadería y repostería':7,'Congelados':30,'Enlatados':30,'Salsas y condimentos':14,'Snacks y dulces':14,
  'Bebidas':14,'Medicamentos':30,'Cuidado personal':30,'Limpieza':30,'Bebé':14,'Mascotas':14
};
const OPCIONES_ALERTA = [3,7,14,30];
// La categoría "Otro" usa el valor general que ya tenía la persona
const alertaDe = (cat, prefs) => prefs.alertasCat?.[cat] ?? (cat === 'Otro' ? prefs.alertaDefecto : (ALERTAS_CAT[cat] ?? prefs.alertaDefecto));

function status(p){
  const d = daysUntil(p.exp);
  if(d<0) return 'expired';
  if(d<=3) return 'danger';
  if(d<=p.alert) return 'warn';
  return 'ok';
}

function daysLabel(d){
  if(d<0) return 'Vencido';
  if(d===0) return 'Hoy';
  if(d===1) return 'Mañana';
  return `${d} días`;
}

function getBarWidth(days,alert){
  if(days<0) return 100;
  if(days===0) return 95;
  if(days<=3) return 75;
  if(days<=alert) return 45;
  if(days<=30) return 20;
  return 8;
}

const pillClass = st => st==='ok' ? 'ad-pill--ok' : st==='warn' ? 'ad-pill--warn' : 'ad-pill--danger';
const pillIcon = st => (st==='ok' ? '✓' : '');
const barClass = st => st==='ok' ? '' : st==='warn' ? 'ad-bar--warn' : 'ad-bar--danger';

const svgProps = {width:24,height:24,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:2,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true};
const Ico = {
  home:(<svg {...svgProps}><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>),
  stats:(<svg {...svgProps}><path d="M5 21V12M12 21V4M19 21v-6"/></svg>),
  history:(<svg {...svgProps}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>),
  user:(<svg {...svgProps}><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>),
  search:(<svg {...svgProps}><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>),
  filtros:(<svg {...svgProps}><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/></svg>),
  exportar:(<svg {...svgProps}><path d="M12 4v11M8 8l4-4 4 4M5 14v5h14v-5"/></svg>),
  escanear:(<svg {...svgProps}><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M8 12h8"/></svg>),
  camera:(<svg {...svgProps}><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/></svg>),
  plus:(<svg {...svgProps} width={28} height={28} strokeWidth={2.6}><path d="M12 5v14M5 12h14"/></svg>),
};

const CATS_RAPIDAS=['Lácteos','Carnes','Frutas y verduras','Panadería y repostería','Bebidas','Enlatados','Medicamentos'];
// Vida útil típica (en días) para sugerir la fecha según la categoría
const VIDA_UTIL={
  'Lácteos':7,'Carnes':3,'Pescados y mariscos':2,'Frutas y verduras':7,'Granos y cereales':365,'Panadería y repostería':5,
  'Congelados':90,'Enlatados':540,'Salsas y condimentos':180,'Snacks y dulces':120,'Bebidas':30,'Medicamentos':365,
  'Cuidado personal':365,'Limpieza':365,'Bebé':180,'Mascotas':180,'Otro':30,
};
const textoVida=d=>d<14?`${d} días`:d<60?`${Math.round(d/7)} semanas`:d<700?`${Math.round(d/30)} meses`:'2 años';
const TileCat=({cat,size=36,libre=false})=><ArtCat cat={cat} size={size} libre={libre}/>;
const IcoCompartir=()=>(
  <svg {...svgProps} width="20" height="20"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>
);

const BellIcon=()=>(
  <svg {...svgProps} width="22" height="22"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
);

const LOGO=()=>(
  <div className="ad-logo">
    <svg width="30" height="30" viewBox="0 0 80 80" aria-hidden="true">
      <path d="M40 14 C40 14 56 25 56 38 C56 50 48 58 40 61 C32 58 24 50 24 38 C24 25 40 14 40 14Z" fill="none" stroke="var(--green)" strokeWidth="4" strokeLinecap="round"/>
      <polyline points="32,38 38,44 49,31" fill="none" stroke="var(--green)" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  </div>
);

function Navbar({tab,cuenta,foto,onTab,onAdd,onCuenta}){
  const item=(id,lbl,ico,active,onClick)=>(
    <button key={id} className={`ad-nav__item${active?' is-active':''}`} onClick={onClick} aria-current={active?'page':undefined}>
      <span style={{display:'flex'}}>{ico}</span>
      <span className="ad-nav__lbl">{lbl}</span>
    </button>
  );
  // Al bajar la pantalla la barra se compacta (solo íconos) y al subir vuelve a su tamaño, como en Instagram
  const [compacta,setCompacta]=useState(false);
  useEffect(()=>{
    const previo=new WeakMap();
    const alDesplazar=(e)=>{
      const el=e.target===document?document.scrollingElement:e.target;
      if(!el||typeof el.scrollTop!=='number'||(el.closest&&el.closest('.ad-overlay')))return;
      const y=el.scrollTop;
      const antes=previo.has(el)?previo.get(el):0;
      if(y<=24){setCompacta(false);previo.set(el,y);return;}
      if(y-antes>8){setCompacta(true);previo.set(el,y);}
      else if(antes-y>8){setCompacta(false);previo.set(el,y);}
    };
    document.addEventListener('scroll',alDesplazar,true);
    return()=>document.removeEventListener('scroll',alDesplazar,true);
  },[]);
  // Con el teclado abierto (escribiendo en un campo) la barra se oculta, como en Instagram
  const [tecladoAbierto,setTecladoAbierto]=useState(false);
  useEffect(()=>{
    const esCampo=(el)=>!!el&&((el.tagName==='INPUT'&&!['checkbox','radio','button','submit','file','range'].includes(el.type))||el.tagName==='TEXTAREA');
    const alEnfocar=(e)=>{if(esCampo(e.target))setTecladoAbierto(true);};
    const alSalir=()=>setTimeout(()=>setTecladoAbierto(esCampo(document.activeElement)),0);
    document.addEventListener('focusin',alEnfocar);
    document.addEventListener('focusout',alSalir);
    return()=>{document.removeEventListener('focusin',alEnfocar);document.removeEventListener('focusout',alSalir);};
  },[]);
  return (
    <nav className={`ad-card ad-nav${compacta?' is-compact':''}`} aria-label="Navegación principal" hidden={tecladoAbierto}>
      {item('home','Inicio',Ico.home,tab==='home'&&!cuenta,()=>onTab('home'))}
      {item('estadisticas','Estadísticas',Ico.stats,tab==='estadisticas'&&!cuenta,()=>onTab('estadisticas'))}
      <button className="ad-nav__fab" onClick={onAdd} aria-label="Agregar producto">
        <span className="ad-nav__fab-btn">{Ico.plus}</span><span className="ad-nav__lbl">Agregar</span>
      </button>
      {item('historial','Historial',Ico.history,tab==='historial'&&!cuenta,()=>onTab('historial'))}
      {item('cuenta','Cuenta',foto?<img className="ad-nav__foto" src={foto} alt=""/>:Ico.user,cuenta,onCuenta)}
    </nav>
  );
}

// Recorta la foto al centro (cuadrada), la reduce a 256 px y la convierte a JPEG liviano (~20 KB)
function redimensionarFoto(archivo,lado=256){
  return new Promise((resolve,reject)=>{
    const url=URL.createObjectURL(archivo);
    const img=new Image();
    img.onload=()=>{
      const min=Math.min(img.width,img.height);
      const canvas=document.createElement('canvas');
      canvas.width=lado;canvas.height=lado;
      canvas.getContext('2d').drawImage(img,(img.width-min)/2,(img.height-min)/2,min,min,0,0,lado,lado);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg',0.8));
    };
    img.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('imagen'));};
    img.src=url;
  });
}

const TITULOS = {hogar:'Mi hogar',perfil:'Editar perfil',prefs:'Preferencias',config:'Configuración',faq:'Ayuda y FAQ',contacto:'Contacto y soporte',legal:'Términos y privacidad',eliminar:'Eliminar cuenta',version:'Versión'};
const PADRE = {hogar:'menu',perfil:'menu',prefs:'menu',config:'menu',faq:'config',contacto:'config',legal:'config',eliminar:'config',version:'config'};

function PerfilVista({usuario,nombre,iniciales,foto,fotoPropia,onNombre}){
  const [valor,setValor]=useState(nombre);
  const [guardando,setGuardando]=useState(false);
  const [procesando,setProcesando]=useState(false);
  const [msg,setMsg]=useState('');
  const [err,setErr]=useState('');
  const conClave=(usuario.providerData||[]).some(p=>p.providerId==='password');

  const fallaFoto=(e)=>{
    console.error(e);
    setErr(`No se pudo guardar la foto${e&&e.code?` (${e.code})`:''}.`);
    setMsg('');
  };

  const elegirFoto=async(e)=>{
    const archivo=e.target.files&&e.target.files[0];
    e.target.value='';
    if(!archivo)return;
    if(!archivo.type.startsWith('image/')){setErr('Elige un archivo de imagen.');setMsg('');return;}
    setProcesando(true);setErr('');setMsg('');
    try{
      const data=await redimensionarFoto(archivo);
      setDoc(doc(db,"perfiles",usuario.uid),{foto:data,actualizado:new Date().toISOString()},{merge:true}).catch(fallaFoto);
      setMsg('Foto actualizada.');
    }catch(er){
      console.error(er);
      setErr('No se pudo leer la imagen. Prueba con otra foto.');
    }
    setProcesando(false);
  };

  const quitarFoto=()=>{
    setErr('');
    setDoc(doc(db,"perfiles",usuario.uid),{foto:'',actualizado:new Date().toISOString()},{merge:true}).catch(fallaFoto);
    setMsg('Foto eliminada.');
  };

  const guardarNombre=async()=>{
    const limpio=valor.trim();
    if(!limpio){setErr('Escribe tu nombre.');setMsg('');return;}
    setGuardando(true);setErr('');setMsg('');
    try{
      await updateProfile(auth.currentUser,{displayName:limpio});
      onNombre(limpio);
      setMsg('Nombre actualizado.');
    }catch(e){console.error(e);setErr('No se pudo actualizar el nombre. Inténtalo de nuevo.');}
    setGuardando(false);
  };

  const enviarEnlace=async()=>{
    setGuardando(true);setErr('');setMsg('');
    try{
      await sendPasswordResetEmail(auth,usuario.email);
      setMsg('Te enviamos un enlace a tu correo para cambiar la contraseña. Revisa también la carpeta de spam.');
    }catch(e){console.error(e);setErr('No se pudo enviar el enlace. Inténtalo de nuevo.');}
    setGuardando(false);
  };

  return (
    <>
      {err&&<div className="ad-note ad-note--danger" role="alert" style={{marginBottom:10}}>{err}</div>}
      {msg&&<div className="ad-note" style={{marginBottom:10}}>✓ {msg}</div>}
      <div style={{textAlign:'center',marginBottom:14}}>
        {foto?<img className="ad-foto" src={foto} alt="Tu foto de perfil"/>:<div className="ad-foto">{iniciales}</div>}
        <label className="ad-btn ad-btn--ghost ad-btn--sm" style={{width:'auto',display:'inline-flex',padding:'0 18px',opacity:procesando?0.7:1}}>
          {procesando?'Procesando...':'Cambiar foto'}
          <input type="file" accept="image/*" onChange={elegirFoto} disabled={procesando} style={{display:'none'}}/>
        </label>
        {fotoPropia&&<div><button className="ad-link ad-link--danger" onClick={quitarFoto}>Quitar foto</button></div>}
      </div>
      <div className="ad-card" style={{overflow:'hidden',marginBottom:12}}>
        <label className="ad-field"><span className="ad-field__label">Nombre</span>
          <input maxLength={80} value={valor} onChange={e=>setValor(e.target.value)} placeholder="Tu nombre" autoComplete="name"/>
        </label>
        <div className="ad-field"><span className="ad-field__label">Correo electrónico</span>
          <div style={{padding:'6px 0',color:'var(--text2)',wordBreak:'break-all'}}>{usuario.email}</div>
        </div>
      </div>
      <button className="ad-btn" onClick={guardarNombre} disabled={guardando} style={{opacity:guardando?0.7:1}}>{guardando?'Guardando...':'Guardar cambios'}</button>
      <h3 className="ad-section" style={{margin:'20px 0 8px'}}>Contraseña</h3>
      {conClave?(
        <>
          <p className="ad-muted" style={{marginBottom:10,lineHeight:1.5}}>Te enviaremos un enlace a tu correo para elegir una contraseña nueva.</p>
          <button className="ad-btn ad-btn--ghost" onClick={enviarEnlace} disabled={guardando}>Enviar enlace para cambiarla</button>
        </>
      ):(
        <p className="ad-muted" style={{lineHeight:1.5}}>Iniciaste sesión con Google, Facebook o Apple, así que tu contraseña se gestiona desde esa cuenta.</p>
      )}
    </>
  );
}

function PrefsVista({prefs,onPrefs,onAplicar,numActivos,verificado,usuario}){
  const [abierto,setAbierto]=useState(false);
  const [push,setPush]=useState('cargando');
  const [pushMsg,setPushMsg]=useState('');
  const [pushOcupado,setPushOcupado]=useState(false);
  useEffect(()=>{let vivo=true;estadoPush(usuario.uid).then(e=>{if(vivo)setPush(e);});return()=>{vivo=false;};},[usuario.uid]);
  const alternarPush=async()=>{
    setPushMsg('');setPushOcupado(true);
    try{
      if(push==='activo')setPush(await desactivarPush(usuario.uid));
      else{
        const r=await activarPush(usuario.uid,usuario.displayName||(usuario.email||'').split('@')[0]);
        setPush(r);
        if(r==='bloqueado')setPushMsg('Los avisos están bloqueados para este sitio. Actívalos en los ajustes del navegador y vuelve a intentarlo.');
      }
    }catch(e){console.error(e);setPushMsg('No se pudieron activar los avisos. Revisa tu conexión e inténtalo de nuevo.');}
    finally{setPushOcupado(false);}
  };
  const [tema,setTema]=useState(()=>{try{const t=localStorage.getItem(TEMA_KEY)||'auto';return t==='oscuro'&&localStorage.getItem(ESTILO_KEY)==='aurora'?'aurora':t;}catch(e){return 'auto';}});
  const cambiarTema=(id)=>{
    const t=id==='aurora'?'oscuro':id;
    const oscuroAntes=document.documentElement.dataset.tema==='oscuro'||(!document.documentElement.dataset.tema&&window.matchMedia('(prefers-color-scheme: dark)').matches);
    setTema(id);aplicarTema(t,id==='aurora'?'aurora':null);try{localStorage.setItem(TEMA_KEY,t);if(id==='aurora')localStorage.setItem(ESTILO_KEY,'aurora');else localStorage.removeItem(ESTILO_KEY);}catch(e){}
    const oscuroDespues=t==='oscuro'||(t==='auto'&&window.matchMedia('(prefers-color-scheme: dark)').matches);
    // En la app instalada (iPhone) la barra superior solo se repinta al volver a cargar: se recarga si cambió claro/oscuro
    const instalada=window.navigator.standalone===true||window.matchMedia('(display-mode: standalone)').matches;
    if(instalada&&oscuroAntes!==oscuroDespues){
      try{sessionStorage.setItem('recarga_tema','1');}catch(e){}
      // Desvanece la pantalla antes de recargar para que el cambio no se sienta brusco
      document.body.style.transition='opacity 0.18s ease';document.body.style.opacity='0';
      setTimeout(()=>window.location.reload(),200);
    }
  };
  return (
    <>
      <h3 className="ad-section" style={{margin:'4px 0 8px'}}>Avisos</h3>
      <div className="ad-card" style={{overflow:'hidden',marginBottom:8}}>
        <button className="ad-sheet__row" style={{padding:'0 14px',borderTop:0}} onClick={()=>setAbierto(!abierto)} aria-expanded={abierto}>
          Días de alerta por categoría
          <span style={{marginLeft:'auto',color:'var(--text2)',fontSize:'.875rem'}}>{abierto?'Ocultar':'Editar'}</span>
        </button>
        {abierto&&(
          <>
            {CATS.map(c=>(
              <div className="ad-row" key={c}>
                <span>{c}</span>
                <select className="ad-select-sm" aria-label={`Días de alerta para ${c}`} value={alertaDe(c,prefs)}
                  onChange={e=>{const n=parseInt(e.target.value);onPrefs(c==='Otro'?{alertaDefecto:n}:{alertasCat:{...(prefs.alertasCat||{}),[c]:n}});}}>
                  {OPCIONES_ALERTA.map(n=><option key={n} value={n}>{n} días</option>)}
                </select>
              </div>
            ))}
            <div className="ad-row">
              <button className="ad-link" onClick={()=>onPrefs({alertasCat:{},alertaDefecto:7})}>Restablecer sugeridos</button>
              <button className="ad-link" onClick={onAplicar}>Aplicar a mis {numActivos} productos</button>
            </div>
          </>
        )}
        <div className="ad-row">
          <span>Resumen por correo</span>
          <button className="ad-toggle" role="switch" aria-checked={prefs.correo} aria-label="Resumen por correo" onClick={()=>onPrefs({correo:!prefs.correo})}/>
        </div>
        {push!=='cargando'&&(
          <div className="ad-row">
            <span>Avisos en este dispositivo</span>
            <button className="ad-toggle" role="switch" aria-checked={push==='activo'} aria-label="Avisos en este dispositivo" disabled={push==='no-soportado'||pushOcupado} onClick={alternarPush}/>
          </div>
        )}
        {push==='no-soportado'&&<p className="ad-muted" style={{padding:'0 2px 8px',lineHeight:1.5}}>Este navegador no admite avisos. En iPhone, instala Al Día en la pantalla de inicio (Compartir, Agregar a inicio) y vuelve a entrar.</p>}
        {pushMsg&&<p className="ad-muted" style={{padding:'0 2px 8px',lineHeight:1.5}} role="alert">{pushMsg}</p>}
        {prefs.correo&&verificado===false&&<p className="ad-muted" style={{padding:'0 2px 8px',lineHeight:1.5}}>Para recibir el resumen, verifica tu correo con el enlace que te enviamos al registrarte.</p>}
      </div>
      <p className="ad-muted" style={{marginBottom:16,lineHeight:1.5}}>Cada categoría tiene sus días de alerta sugeridos: la carne avisa más cerca de la fecha y los enlatados con más tiempo. Se aplican a los productos nuevos. Si activas el resumen por correo, te enviamos la lista una vez al día al abrir la app con productos vencidos o por vencer. Con los avisos del dispositivo recibes un resumen cada día a las 8:00 a. m., aunque la app esté cerrada.</p>
      <h3 className="ad-section" style={{margin:'4px 0 8px'}}>Apariencia</h3>
      <div className="ad-chips">
        {[['auto','Automático'],['claro','Claro'],['oscuro','Oscuro'],['aurora','Aurora']].map(([id,lbl])=>(
          <button key={id} className="ad-chip" aria-pressed={tema===id} onClick={()=>cambiarTema(id)}>{lbl}</button>
        ))}
      </div>
      <p className="ad-muted" style={{marginTop:10,lineHeight:1.5}}>Automático usa el modo claro u oscuro de tu teléfono. Aurora es un modo oscuro con fondo y tarjetas de cristal.</p>
    </>
  );
}

const FAQ = [
  {q:'¿Cómo agrego un producto?',a:'Toca el botón verde "+" de la barra inferior. Escribe el nombre, elige la categoría y la fecha de vencimiento (son obligatorios) y toca Guardar. Si quieres, también puedes registrar cantidad, precio y con cuántos días de anticipación quieres la alerta.'},
  {q:'¿Qué significan los colores y etiquetas?',a:'Vencido y Urgente (3 días o menos) se muestran en rojo. Por vencer, que es cuando entra en el periodo de alerta que elegiste, va en amarillo. Al día, cuando aún falta tiempo, va en verde.'},
  {q:'¿Cuándo me avisa la app?',a:'La alerta depende de la categoría (por ejemplo, la carne avisa más cerca de la fecha y los enlatados con más tiempo) y puedes cambiarla en Cuenta, Preferencias, o en cada producto. Al abrir la app verás los avisos en la campanita y en cada producto. Si tienes activado el resumen por correo, también te enviamos la lista de productos vencidos o por vencer.'},
  {q:'¿Cómo funcionan las recetas sugeridas?',a:'En Inicio, la tarjeta verde te propone una receta con los productos que están por vencer (que aún no han vencido). Si hay varios, buscamos la receta que use la mayor cantidad posible. Desliza la tarjeta para ver otras recetas. Si nada está por vencer, la tarjeta te muestra un mensaje. No se sugieren recetas con productos ya vencidos, medicamentos ni productos de limpieza.'},
  {q:'¿Qué hacen "Ya la usé" y "Botar"?',a:'Mueven el producto al Historial como consumido o descartado. Con eso se calculan tus estadísticas.'},
  {q:'¿Cómo recupero un producto del historial?',a:'Entra a Historial y toca Restaurar en el producto. Vuelve a tu lista de Inicio.'},
  {q:'¿Cómo funciona la meta de desperdicio?',a:'En Estadísticas toca Editar en "Tu meta de desperdicio" y escribe cuánto dinero como máximo quieres perder cada mes. La app lo compara con el valor de los productos que descartaste ese mes, usando los precios que registraste.'},
  {q:'¿Puedo compartir mi lista?',a:'Sí. En Inicio toca Compartir y crea un enlace. Quien lo reciba verá tu lista dentro de Al Día sin necesitar cuenta y podrá descargar la app. El enlace vence a los 7 días y puedes desactivarlo cuando quieras.'},
  {q:'¿Mis datos son privados?',a:'Sí. Cada cuenta solo puede ver y modificar sus propios productos.'},
  {q:'¿Cómo cambio mi contraseña?',a:'Entra a Cuenta, luego Editar perfil, y toca "Enviar enlace para cambiarla". Te llegará un correo con el enlace. Si iniciaste sesión con Google, Facebook o Apple, la contraseña se cambia desde esa cuenta.'},
];

function FaqVista(){
  return (
    <div>
      {FAQ.map(f=>(
        <details key={f.q} className="ad-faq">
          <summary>{f.q}</summary>
          <p>{f.a}</p>
        </details>
      ))}
    </div>
  );
}

function ContactoVista({usuario}){
  const cuerpo=encodeURIComponent(`\n\n---\nUsuario: ${usuario.email}\nVersión: ${APP_VERSION}`);
  const wa=SOPORTE_WHATSAPP?`https://wa.me/${SOPORTE_WHATSAPP}?text=${encodeURIComponent('Hola, necesito ayuda con Al Día.')}`:'';
  return (
    <>
      <p className="ad-muted" style={{marginBottom:14,lineHeight:1.5}}>¿Tienes una duda, una sugerencia o encontraste un problema? Escríbenos y te respondemos lo antes posible.</p>
      <a className="ad-btn" href={`mailto:${SOPORTE_EMAIL}?subject=${encodeURIComponent('Soporte Al Día')}&body=${cuerpo}`}>Escribir por correo</a>
      {wa&&<a className="ad-btn ad-btn--ghost" href={wa} target="_blank" rel="noopener noreferrer">Escribir por WhatsApp</a>}
      <a className="ad-btn ad-btn--ghost" href={`mailto:${SOPORTE_EMAIL}?subject=${encodeURIComponent('Reporte de problema - Al Día')}&body=${cuerpo}`}>Reportar un problema</a>
      <p className="ad-muted" style={{marginTop:14}}>Correo de soporte: {SOPORTE_EMAIL}</p>
    </>
  );
}

function DiagnosticoPantalla(){
  const [datos,setDatos]=useState(null);
  const medir=()=>{
    const alto=(css)=>{
      const el=document.createElement('div');
      el.style.cssText=`position:fixed;left:0;top:0;width:1px;visibility:hidden;pointer-events:none;${css}`;
      document.body.appendChild(el);
      const h=Math.round(el.getBoundingClientRect().height);
      document.body.removeChild(el);
      return h;
    };
    const zona=(lado)=>{
      const el=document.createElement('div');
      el.style.cssText=`position:fixed;visibility:hidden;pointer-events:none;padding-${lado}:env(safe-area-inset-${lado},0px)`;
      document.body.appendChild(el);
      const v=getComputedStyle(el)[lado==='top'?'paddingTop':'paddingBottom'];
      document.body.removeChild(el);
      return v;
    };
    const nav=document.querySelector('.ad-nav');
    const root=document.getElementById('root');
    const vv=window.visualViewport;
    setDatos([
      ['App instalada',(window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone)?'sí':'no'],
      ['screen (ancho x alto)',`${window.screen.width} x ${window.screen.height}`],
      ['window.innerHeight',window.innerHeight],
      ['visualViewport.height',vv?Math.round(vv.height):'-'],
      ['clientHeight',document.documentElement.clientHeight],
      ['100vh',alto('height:100vh')],
      ['100dvh',alto('height:100dvh')],
      ['100svh',alto('height:100svh')],
      ['100lvh',alto('height:100lvh')],
      ['Zona segura arriba',zona('top')],
      ['Zona segura abajo',zona('bottom')],
      ['Alto de #root',root?Math.round(root.getBoundingClientRect().height):'-'],
      ['Borde inferior de la barra',nav?Math.round(nav.getBoundingClientRect().bottom):'-'],
    ]);
  };
  return (
    <div style={{textAlign:'left'}}>
      <button className="ad-btn ad-btn--ghost ad-btn--sm" onClick={medir}>Medir pantalla</button>
      {datos&&(
        <div className="ad-card" style={{marginTop:10,overflow:'hidden'}}>
          {datos.map(([k,v])=>(
            <div key={k} className="ad-row" style={{minHeight:40,padding:'8px 14px',fontSize:'0.875rem'}}>
              <span className="ad-muted">{k}</span><strong>{String(v)}</strong>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function EliminarCuentaVista({usuario}){
  const [texto,setTexto]=useState('');
  const [clave,setClave]=useState('');
  const [trabajando,setTrabajando]=useState(false);
  const [error,setError]=useState('');
  const proveedor=(usuario.providerData?.[0]?.providerId)||'password';
  const conClave=proveedor==='password';
  const listo=texto.trim().toUpperCase()==='ELIMINAR'&&(!conClave||clave.length>0)&&!trabajando;

  const reautenticar=async()=>{
    if(conClave){
      await reauthenticateWithCredential(usuario,EmailAuthProvider.credential(usuario.email,clave));
    }else{
      const prov=proveedor==='google.com'?new GoogleAuthProvider():proveedor==='facebook.com'?new FacebookAuthProvider():new OAuthProvider(proveedor);
      await reauthenticateWithPopup(usuario,prov);
    }
  };

  const eliminar=async()=>{
    setError('');setTrabajando(true);
    try{
      // 1) Confirmar identidad antes de borrar nada
      await reautenticar();
      // 2) Borrar productos (en tandas) y perfil
      const snap=await getDocs(query(collection(db,'productos'),where('uid','==',usuario.uid)));
      for(let i=0;i<snap.docs.length;i+=400){
        const batch=writeBatch(db);
        snap.docs.slice(i,i+400).forEach(d=>batch.delete(d.ref));
        await batch.commit();
      }
      try{await deleteDoc(doc(db,'push',usuario.uid));}catch(e){console.error(e);}
      try{await deleteDoc(doc(db,'hogares',usuario.uid));}catch(e){console.error(e);}
      try{await deleteDoc(doc(db,'perfiles',usuario.uid));}catch(e){console.error(e);}
      // 3) Borrar la cuenta de acceso
      await deleteUser(usuario);
      try{localStorage.clear();}catch(e){}
      await limpiarDatosLocales();
    }catch(e){
      console.error(e);
      const c=e?.code||'';
      setError(c==='auth/wrong-password'||c==='auth/invalid-credential'?'La contraseña no es correcta.'
        :c==='auth/popup-closed-by-user'||c==='auth/cancelled-popup-request'?'Cancelaste la verificación. Inténtalo de nuevo.'
        :c==='auth/network-request-failed'?'Sin conexión. Revisa tu internet e inténtalo de nuevo.'
        :'No pudimos eliminar la cuenta. Inténtalo de nuevo o escríbenos a '+SOPORTE_EMAIL+'.');
      setTrabajando(false);
    }
  };

  return (
    <div>
      <p style={{color:'var(--text2)',lineHeight:1.55,marginBottom:12}}>Se eliminarán de forma definitiva tu cuenta, tu perfil y todos tus productos, incluido el historial. No se puede deshacer.</p>
      <p style={{color:'var(--text2)',lineHeight:1.55,marginBottom:16}}>Las listas que hayas compartido dejan de ser válidas por sí solas cuando vencen (máximo 7 días).</p>
      <div className="ad-card" style={{overflow:'hidden',marginBottom:12}}>
      {conClave&&(
        <label className="ad-field"><span className="ad-field__label">Tu contraseña</span>
          <input type="password" autoComplete="current-password" value={clave} onChange={e=>setClave(e.target.value)}/>
        </label>
      )}
      <label className="ad-field"><span className="ad-field__label">Escribe ELIMINAR para confirmar</span>
        <input type="text" autoCapitalize="characters" autoComplete="off" value={texto} onChange={e=>setTexto(e.target.value)}/>
      </label>
      </div>
      {!conClave&&<p className="ad-muted" style={{marginBottom:12}}>Te pediremos iniciar sesión de nuevo con tu cuenta para confirmar que eres tú.</p>}
      {error&&<p role="alert" style={{color:'var(--danger)',marginBottom:12}}>{error}</p>}
      <button className="ad-btn ad-btn--danger" disabled={!listo} onClick={eliminar}>{trabajando?'Eliminando…':'Eliminar mi cuenta'}</button>
    </div>
  );
}

function VersionVista(){
  const [actualizando,setActualizando]=useState(false);
  const actualizar=async()=>{
    setActualizando(true);
    try{
      if('serviceWorker' in navigator){
        const regs=await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r=>r.update()));
      }
      if(window.caches){
        const keys=await caches.keys();
        await Promise.all(keys.map(k=>caches.delete(k)));
      }
    }catch(e){console.error(e);}
    window.location.reload();
  };
  return (
    <div style={{textAlign:'center',padding:'8px 0'}}>
      <h3 className="ad-section" style={{margin:'6px 0 2px'}}>Al Día</h3>
      <p className="ad-muted">Versión {APP_VERSION}</p>
      <p className="ad-muted" style={{margin:'14px 0 18px',lineHeight:1.5}}>Controla los vencimientos de tus productos del hogar y reduce el desperdicio.</p>
      <button className="ad-btn ad-btn--ghost" onClick={actualizar} disabled={actualizando}>{actualizando?'Actualizando...':'Buscar actualización'}</button>
      <p className="ad-muted" style={{marginTop:10,lineHeight:1.5}}>Si no ves los últimos cambios, toca aquí para recargar la app.</p>
      <h3 className="ad-section" style={{margin:'22px 0 8px',textAlign:'left'}}>Diagnóstico de pantalla</h3>
      <DiagnosticoPantalla/>
    </div>
  );
}

function CuentaSheet({saludo,usuario,nombre,iniciales,foto,fotoPropia,prefs,onPrefs,onAplicarAlertas,numActivos,onNombre,onClose,onLogout,hogarCtx,productos}){
  const [vista,setVista]=useState('menu');
  const principal=[
    {t:'Mi hogar',to:'hogar'},
    {t:'Editar perfil',to:'perfil'},
    {t:'Preferencias',to:'prefs'},
    {t:'Configuración',to:'config'},
  ];
  const config=[
    {t:'Ayuda y FAQ',to:'faq'},
    {t:'Contacto y soporte',to:'contacto'},
    {t:'Términos y privacidad',to:'legal'},
    {t:'Eliminar cuenta',to:'eliminar'},
    {t:'Versión',to:'version'},
  ];
  const lista=vista==='menu'?principal:vista==='config'?config:null;
  return (
    <div className="ad-overlay" onClick={onClose}>
      <div className="ad-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-label={TITULOS[vista]||'Cuenta'}>
        <div className="ad-sheet__handle"/>
        {vista==='menu'?(
          <div className="ad-profile">
            <div className="ad-avatar ad-avatar--solid">
              {foto?<img src={foto} alt="perfil"/>:iniciales}
            </div>
            <div style={{minWidth:0}}>
              <div className="ad-profile__hi">{saludo}</div>
              <div className="ad-profile__name">{nombreVisible(nombre)}</div>
              <div className="ad-muted" style={{wordBreak:'break-all'}}>{usuario.email}</div>
            </div>
          </div>
        ):(
          <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:8}}>
            <button className="ad-link" onClick={()=>setVista(PADRE[vista])}>← Volver</button>
            <h2 className="ad-section" style={{margin:0}}>{TITULOS[vista]}</h2>
          </div>
        )}
        {lista&&(
          <>
            <p className="ad-eyebrow">{vista==='menu'?'Cuenta':'Ayuda y legal'}</p>
            <div className="ad-card ad-group">
              {lista.map(f=>(
                <button key={f.t} className="ad-sheet__row" onClick={()=>setVista(f.to)}>
                  {f.t}
                  <span style={{marginLeft:'auto',color:'var(--text2)',fontSize:'1.25rem'}}>›</span>
                </button>
              ))}
            </div>
          </>
        )}
        {vista==='menu'&&(
          <button className="ad-btn ad-btn--danger" onClick={onLogout}>Cerrar sesión</button>
        )}
        {vista==='hogar'&&<HogarVista usuario={usuario} h={hogarCtx} productos={productos}/>}
        {vista==='perfil'&&<PerfilVista usuario={usuario} nombre={nombre} iniciales={iniciales} foto={foto} fotoPropia={fotoPropia} onNombre={onNombre}/>}
        {vista==='prefs'&&<PrefsVista prefs={prefs} onPrefs={onPrefs} onAplicar={onAplicarAlertas} numActivos={numActivos} verificado={usuario.emailVerified} usuario={usuario}/>}
        {vista==='faq'&&<FaqVista/>}
        {vista==='contacto'&&<ContactoVista usuario={usuario}/>}
        {vista==='legal'&&<LegalVista/>}
        {vista==='eliminar'&&<EliminarCuentaVista usuario={usuario}/>}
        {vista==='version'&&<VersionVista/>}
      </div>
    </div>
  );
}

function EmptyStateNuevo({onAgregar,onCategoria,onAgregarEjemplo}){
  const ejemplos=[
    {name:'Leche entera',cat:'Lácteos',exp:fechaEn(5)},
    {name:'Pollo fresco',cat:'Carnes',exp:fechaEn(2)},
    {name:'Zanahorias',cat:'Frutas y verduras',exp:fechaEn(12)},
    {name:'Ibuprofeno',cat:'Medicamentos',exp:fechaEn(400)},
    {name:'Jugo natural',cat:'Bebidas',exp:fechaEn(8)},
  ];
  return (
    <div className="ad-empty">
      <h2>¡Bienvenido a Al Día!</h2>
      <p className="ad-muted" style={{maxWidth:280,lineHeight:1.6}}>Empieza registrando tus productos y nunca más se te vencerá nada en casa.</p>
      <div style={{width:'100%',display:'flex',flexDirection:'column',gap:8}}>
        {[{n:'1',title:'Agrega un producto',sub:'con su fecha de vencimiento'},{n:'2',title:'Recibe alertas',sub:'antes de que venza'},{n:'3',title:'Márcalo como usado',sub:'y lleva el control'}].map(s=>(
          <div key={s.n} className="ad-card ad-step">
            <div className="ad-step__n">{s.n}</div>
            <div><div style={{fontWeight:700}}>{s.title}</div><div className="ad-muted">{s.sub}</div></div>
          </div>
        ))}
      </div>
      <button className="ad-btn" onClick={onAgregar}>Agregar mi primer producto</button>
      <div style={{width:'100%'}}>
        <p className="ad-muted" style={{textAlign:'center',fontWeight:700,marginBottom:10}}>O prueba con estos ejemplos</p>
        <div className="ad-grid2">
          {ejemplos.map((ej,i)=>(
            <div key={i} className="ad-card ad-pad" style={{padding:12}}>
              <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:10}}>
                <div style={{minWidth:0}}>
                  <div className="ad-item__name" style={{fontSize:'.9375rem'}}>{ej.name}</div>
                  <div className="ad-muted" style={{fontSize:'.75rem'}}>{ej.cat}</div>
                </div>
              </div>
              <button className="ad-btn ad-btn--sm" onClick={()=>onAgregarEjemplo(ej)}>+ Agregar</button>
            </div>
          ))}
        </div>
      </div>
      <div style={{width:'100%'}}>
        <p className="ad-muted" style={{textAlign:'center',marginBottom:10}}>O empieza por categoría</p>
        <div className="ad-grid2">
          {[{cat:'Lácteos'},{cat:'Carnes'},{cat:'Medicamentos'},{cat:'Bebidas'}].map(c=>(
            <button key={c.cat} className="ad-chip" style={{justifyContent:'center',gap:6}} onClick={()=>onCategoria(c.cat)}>{c.cat}</button>
          ))}
        </div>
      </div>
    </div>
  );
}

function EmptyStateExistente({onAgregar,catsUsadas}){
  return (
    <div className="ad-empty">
      <h2>Sin productos registrados</h2>
      <p className="ad-muted" style={{maxWidth:280,lineHeight:1.6}}>No tienes ningún producto en tu lista en este momento.</p>
      {catsUsadas.length>0&&(
        <div className="ad-card ad-pad" style={{width:'100%'}}>
          <p className="ad-muted" style={{fontWeight:700,marginBottom:10}}>Últimas categorías usadas</p>
          <div className="ad-grid2">
            {catsUsadas.slice(0,4).map(cat=>(
              <div key={cat} className="ad-chip" style={{justifyContent:'center',gap:6}}>{cat}</div>
            ))}
          </div>
        </div>
      )}
      <button className="ad-btn" onClick={onAgregar}>Agregar producto</button>
    </div>
  );
}

// Crea una copia de solo lectura de la lista y devuelve un enlace que se abre sin cuenta
function nuevoToken(){
  const b=new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
}

const conTiempo=(promesa,ms)=>Promise.race([promesa,new Promise((_,rechazar)=>setTimeout(()=>rechazar(new Error('tiempo')),ms))]);

function CompartirModal({activos,uid,nombre,onClose}){
  const [fase,setFase]=useState('inicio'); // inicio | creando | listo | error
  const [token,setToken]=useState('');
  const [copiado,setCopiado]=useState(false);
  const url=token?`${window.location.origin}/?c=${token}`:'';
  const mensaje=`${nombre?`${nombre} te compartió`:'Te compartieron'} su lista de vencimientos en Al Día.`;
  const crear=async()=>{
    setFase('creando');
    const t=nuevoToken();
    const ahora=Date.now();
    try{
      await conTiempo(setDoc(doc(db,'compartidos',t),{
        uid,nombre:String(nombre||'').slice(0,80),creadoMs:ahora,venceMs:ahora+7*86400000,
        expira:Timestamp.fromMillis(ahora+7*86400000),
        productos:[...activos].sort((x,y)=>daysUntil(x.exp)-daysUntil(y.exp)).slice(0,300).map(p=>({name:String(p.name).slice(0,120),cat:String(p.cat).slice(0,40),exp:p.exp,qty:String(p.qty||'').slice(0,60),alert:Number.isFinite(p.alert)?p.alert:7})),
      }),10000);
      setToken(t);setFase('listo');
    }catch(e){console.error(e);setFase('error');}
  };
  const desactivar=async()=>{
    try{await deleteDoc(doc(db,'compartidos',token));}catch(e){console.error(e);}
    setToken('');setFase('inicio');
  };
  const copiar=async()=>{try{await navigator.clipboard.writeText(url);setCopiado(true);setTimeout(()=>setCopiado(false),2000);}catch(e){alert('No se pudo copiar.');}};
  const nativo=async()=>{if(navigator.share){try{await navigator.share({title:'Al Día',text:mensaje,url});}catch{ /* compartir cancelado */ }}else copiar();};
  const whatsapp=()=>window.open(`https://wa.me/?text=${encodeURIComponent(`${mensaje} ${url}`)}`,'_blank','noopener,noreferrer');
  const correo=()=>window.open(`mailto:?subject=${encodeURIComponent('Mi lista de vencimientos - Al Día')}&body=${encodeURIComponent(`${mensaje}\n\n${url}`)}`,'_blank','noopener,noreferrer');
  return (
    <div className="ad-overlay" onClick={onClose}>
      <div className="ad-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-label="Compartir lista">
        <div className="ad-sheet__handle"/>
        <h2 className="ad-section" style={{margin:'0 0 4px'}}>Compartir lista</h2>
        {fase!=='listo'?(
          <>
            <p className="ad-muted" style={{marginBottom:16}}>Crea un enlace para que otra persona vea tus {activos.length} producto{activos.length!==1?'s':''} dentro de Al Día, sin necesidad de tener cuenta. Es una copia de tu lista de hoy y el enlace vence en 7 días.</p>
            {fase==='error'&&<div className="ad-note ad-note--danger" role="alert" style={{marginBottom:12}}>No se pudo crear el enlace. Revisa tu conexión e inténtalo de nuevo.</div>}
            <button className="ad-btn" onClick={crear} disabled={fase==='creando'||activos.length===0}>{fase==='creando'?'Creando enlace...':'Crear enlace'}</button>
          </>
        ):(
          <>
            <p className="ad-muted" style={{marginBottom:12}}>Tu enlace está listo. Quien lo abra verá tu lista y podrá descargar la app. Vence en 7 días.</p>
            <div className="ad-card ad-pad ad-sharelink">{url}</div>
            <div className="ad-actions">
              <button className="ad-btn" onClick={nativo}>Compartir enlace</button>
              <button className="ad-btn ad-btn--ghost" onClick={whatsapp}>WhatsApp</button>
              <button className="ad-btn ad-btn--ghost" onClick={correo}>Correo</button>
              <button className="ad-btn ad-btn--ghost" onClick={copiar}>{copiado?'¡Copiado!':'Copiar enlace'}</button>
            </div>
            <button className="ad-link" onClick={desactivar}>Desactivar este enlace</button>
          </>
        )}
        <button className="ad-btn ad-btn--ghost" style={{marginTop:12}} onClick={onClose}>{fase==='listo'?'Listo':'Cancelar'}</button>
      </div>
    </div>
  );
}

function SimpleCharts({descartados,consumidos,catStats}){
  const total=Math.max(1,descartados.length+consumidos.length);
  const maxCat=catStats.length?Math.max(...catStats.map(c=>c.descartados||0)):1;
  return (
    <>
      <div className="ad-card ad-pad">
        <p className="ad-muted" style={{marginBottom:10}}>Consumidos vs Descartados</p>
        <div style={{display:'flex',alignItems:'center',gap:10}}>
          <div style={{flex:1,display:'flex',height:14,borderRadius:8,overflow:'hidden',background:'var(--input)'}}>
            <div style={{width:`${Math.round((consumidos.length/total)*100)}%`,background:'var(--green)'}}/>
            <div style={{width:`${Math.round((descartados.length/total)*100)}%`,background:'var(--danger)'}}/>
          </div>
          <span className="ad-muted" style={{minWidth:90,textAlign:'right'}}>{consumidos.length} ✓ / {descartados.length} ✗</span>
        </div>
        <div style={{display:'flex',gap:16,marginTop:10}}>
          <span className="ad-muted" style={{display:'flex',alignItems:'center',gap:6}}><span style={{width:12,height:12,borderRadius:3,background:'var(--green)'}}/>Consumidos</span>
          <span className="ad-muted" style={{display:'flex',alignItems:'center',gap:6}}><span style={{width:12,height:12,borderRadius:3,background:'var(--danger)'}}/>Descartados</span>
        </div>
      </div>
      {catStats.length>0&&(
        <div className="ad-card ad-pad">
          <p className="ad-muted" style={{marginBottom:10}}>Top categorías</p>
          <div style={{display:'flex',flexDirection:'column',gap:10}}>
            {catStats.slice(0,5).map(c=>{
              const pct=maxCat>0?Math.round((c.descartados/maxCat)*100):0;
              return (
                <div key={c.cat} style={{display:'flex',alignItems:'center',gap:10}}>
                  <div style={{flex:1}}>
                    <div style={{display:'flex',justifyContent:'space-between'}}><span style={{fontSize:'.875rem',fontWeight:700}}>{c.cat}</span><span className="ad-muted">{c.descartados}</span></div>
                    <div className="ad-bar" style={{marginTop:6}}><span style={{width:`${pct}%`}}/></div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

const MESES_CORTOS = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];

function fechaCorta(iso){
  if(!iso)return '';
  return new Date(iso).toLocaleDateString('es-CO',{day:'numeric',month:'short'}).replace('.','');
}

function BarrasMensuales({datos,max,anio}){
  return (
    <div className="ad-card ad-pad">
      <p className="ad-eyebrow">Productos por mes ({anio})</p>
      <div style={{display:'flex',alignItems:'flex-end',gap:4,height:120,borderBottom:'1px solid var(--border)'}}>
        {datos.map(m=>(
          <div key={m.lbl} style={{flex:1,height:'100%',display:'flex',alignItems:'flex-end',justifyContent:'center',gap:2}}>
            <div title={`${m.lbl}: ${m.c} consumidos`} style={{width:'44%',height:`${(m.c/max)*100}%`,minHeight:m.c?4:0,background:'var(--green)',borderRadius:'4px 4px 0 0'}}/>
            <div title={`${m.lbl}: ${m.d} descartados`} style={{width:'44%',height:`${(m.d/max)*100}%`,minHeight:m.d?4:0,background:'var(--danger)',borderRadius:'4px 4px 0 0'}}/>
          </div>
        ))}
      </div>
      <div style={{display:'flex',gap:4,marginTop:6}}>
        {datos.map(m=><span key={m.lbl} className="ad-muted" style={{flex:1,textAlign:'center',fontSize:'0.6875rem'}}>{m.lbl}</span>)}
      </div>
      <div style={{display:'flex',justifyContent:'center',gap:18,marginTop:10,flexWrap:'wrap'}}>
        <span className="ad-muted" style={{display:'flex',alignItems:'center',gap:6}}><span style={{width:12,height:12,borderRadius:3,background:'var(--green)'}}/>Consumidos</span>
        <span className="ad-muted" style={{display:'flex',alignItems:'center',gap:6}}><span style={{width:12,height:12,borderRadius:3,background:'var(--danger)'}}/>Descartados</span>
      </div>
    </div>
  );
}

function RecetaSheet({sug,onClose}){
  const {receta:r,productos,tags}=sug;
  return (
    <div className="ad-overlay" onClick={onClose}>
      <div className="ad-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-label={r.n}>
        <div className="ad-sheet__handle"/>
        <div style={{display:'flex',alignItems:'center',gap:12,marginBottom:8}}>
          <div style={{minWidth:0}}>
            <h2 className="ad-section" style={{margin:0}}>{r.n}</h2>
            <p className="ad-muted">{r.min} min · {r.por} {r.por===1?'porción':'porciones'}</p>
          </div>
        </div>
        <div className="ad-note" style={{margin:'8px 0 4px'}}>Usa tus productos: {productos.map(p=>p.name).join(', ')}</div>
        <h3 className="ad-section" style={{margin:'14px 0 6px'}}>Ingredientes</h3>
        <div>
          {r.ing.map(([txt,tag])=>{
            const porVencer=!!tag&&tags.includes(tag);
            return (
              <div key={txt} className="ad-ing">
                <span aria-hidden="true">•</span>
                <span style={{flex:1}}>{txt}</span>
                {porVencer&&<span className="ad-pill ad-pill--ok">Lo tienes</span>}
              </div>
            );
          })}
        </div>
        <h3 className="ad-section" style={{margin:'14px 0 6px'}}>Preparación</h3>
        <ol className="ad-pasos">{r.pasos.map((t,i)=><li key={i}>{t}</li>)}</ol>
        <p className="ad-muted" style={{margin:'12px 0 16px',lineHeight:1.5}}>Antes de cocinar, revisa que los productos estén en buen estado, y cocina bien las carnes, el pollo, el pescado y los huevos.</p>
        <button className="ad-btn" onClick={onClose}>Cerrar</button>
      </div>
    </div>
  );
}

function ProductCard({p,index,agrego,onClick,onConsumido,onEliminar}){
  const [visible,setVisible]=useState(false);
  const [barW,setBarW]=useState(0);
  const d=daysUntil(p.exp);const st=status(p);
  // Deslizar: a la derecha deja ver "Consumido", a la izquierda "Eliminar" (se confirma tocando el botón)
  const ANCHO=88;
  const [dx,setDx]=useState(0);
  const [arrastrando,setArrastrando]=useState(false);
  const ini=useRef(null);
  const movio=useRef(false);
  const alBajar=e=>{ini.current={x:e.clientX,y:e.clientY,base:dx};movio.current=false;};
  const alMover=e=>{
    const s=ini.current;if(!s)return;
    const mx=e.clientX-s.x;const my=e.clientY-s.y;
    if(!movio.current){
      if(Math.abs(mx)<8)return;
      if(Math.abs(my)>Math.abs(mx)){ini.current=null;return;}
      movio.current=true;setArrastrando(true);
      if(e.currentTarget.setPointerCapture)e.currentTarget.setPointerCapture(e.pointerId);
    }
    setDx(Math.max(-ANCHO,Math.min(ANCHO,s.base+mx)));
  };
  const ajustar=()=>setDx(v=>v>ANCHO/2?ANCHO:v<-ANCHO/2?-ANCHO:0);
  const alSoltar=()=>{
    const s=ini.current;ini.current=null;setArrastrando(false);
    if(s&&movio.current)ajustar();
  };
  const alCancelar=()=>{ini.current=null;setArrastrando(false);if(movio.current)ajustar();};
  const tocar=()=>{
    if(movio.current){movio.current=false;return;}
    if(dx!==0){setDx(0);return;}
    onClick();
  };
  useEffect(()=>{
    const t1=setTimeout(()=>setVisible(true),index*80);
    const t2=setTimeout(()=>setBarW(getBarWidth(d,p.alert)),index*80+300);
    return()=>{clearTimeout(t1);clearTimeout(t2);};
  },[]);
  return (
    <div className="ad-swipe" style={{opacity:visible?1:0,transform:visible?'translateY(0)':'translateY(14px)',transition:'opacity 0.4s ease, transform 0.4s ease'}}>
    <button type="button" className="ad-swipe__pane ad-swipe__pane--ok" tabIndex={dx>0?0:-1}
      style={{opacity:dx>0?1:0,pointerEvents:dx>0?'auto':'none'}}
      onClick={()=>{setDx(0);onConsumido();}}>Consumido</button>
    <button type="button" className="ad-swipe__pane ad-swipe__pane--del" tabIndex={dx<0?0:-1}
      style={{opacity:dx<0?1:0,pointerEvents:dx<0?'auto':'none'}}
      onClick={()=>{setDx(0);onEliminar();}}>Eliminar</button>
    <div className="ad-card ad-product" role="button" tabIndex={0} onClick={tocar}
      onKeyDown={e=>{if(e.key==='Enter')onClick();}}
      onPointerDown={alBajar} onPointerMove={alMover} onPointerUp={alSoltar} onPointerCancel={alCancelar}
      style={{transform:`translateX(${dx}px)`,transition:arrastrando?'none':'transform 0.2s ease'}}>
      <div className="ad-product__row">
        <TileCat cat={p.cat} size={40} libre/>
        <span className={`ad-pill ${pillClass(st)}`}>{pillIcon(st)} {daysLabel(d)}</span>
        <div className="ad-item__body">
          <div className="ad-item__name">{p.name}</div>
          {(p.qty||p.precio||agrego)&&<div className="ad-product__qty">{[p.qty,p.precio?`$${parseFloat(p.precio).toLocaleString('es-CO')}`:'',agrego].filter(Boolean).join(' · ')}</div>}
        </div>
      </div>
      <div className={`ad-bar ${barClass(st)}`}><span style={{width:`${barW}%`,transition:'width 0.8s ease'}}/></div>
    </div>
    </div>
  );
}

export default function App(){
  const [usuario,setUsuario]=useState(null);
  const [cargando,setCargando]=useState(true);
  const [products,setProducts]=useState([]);
  const [esUsuarioNuevo,setEsUsuarioNuevo]=useState(false);
  const [checkingNuevo,setCheckingNuevo]=useState(true);
  const [tab,setTab]=useState('home');
  const [pantalla,setPantalla]=useState('');
  const [filtro,setFiltro]=useState('Todos');
  const [busqueda,setBusqueda]=useState('');
  const [filtroEstado,setFiltroEstado]=useState(null); // null | vencidos | porvencer | aldia
  const [orden,setOrden]=useState('fecha');
  const [editId,setEditId]=useState(null);
  const [form,setForm]=useState({name:'',cat:'Lácteos',exp:'',qty:'',alert:7,precio:''});
  const [alertaManual,setAlertaManual]=useState(false);
  const [guardando,setGuardando]=useState(false);
  const [correoEnviado,setCorreoEnviado]=useState(false);
  const [menuAbierto,setMenuAbierto]=useState(false);
  const [meta,setMeta]=useState(null);
  const [editandoMeta,setEditandoMeta]=useState(false);
  const [valorMeta,setValorMeta]=useState('');
  const [listKey,setListKey]=useState(0);
  const [productosListos,setProductosListos]=useState(false);
  const [catNueva,setCatNueva]=useState('');
  const [scanner,setScanner]=useState(false);
  const [scanMsg,setScanMsg]=useState('');
  const [leyendoFecha,setLeyendoFecha]=useState(false);
  const [msgFecha,setMsgFecha]=useState('');
  const [fechasAlt,setFechasAlt]=useState([]);
  const fotoFechaRef=useRef(null);
  const [compartir,setCompartir]=useState(false);
  const [pista,setPista]=useState(()=>{try{return localStorage.getItem('aldia_pista')!=='1';}catch{return true;}});
  const [masCats,setMasCats]=useState(false);
  const [verTodos,setVerTodos]=useState(false);
  const [instalarEv,setInstalarEv]=useState(null);
  const [instalarOculto,setInstalarOculto]=useState(()=>{try{return localStorage.getItem('aldia_instalar')==='1';}catch{return false;}});
  const yaInstalada=window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true;
  const esIOS=/iphone|ipad|ipod/i.test(navigator.userAgent);
  useEffect(()=>{
    const alPreparar=e=>{e.preventDefault();setInstalarEv(e);};
    const alInstalar=()=>setInstalarEv(null);
    window.addEventListener('beforeinstallprompt',alPreparar);
    window.addEventListener('appinstalled',alInstalar);
    return()=>{window.removeEventListener('beforeinstallprompt',alPreparar);window.removeEventListener('appinstalled',alInstalar);};
  },[]);
  const mostrarInstalar=!yaInstalada&&!instalarOculto&&(!!instalarEv||esIOS);
  const instalarApp=async()=>{
    if(!instalarEv)return;
    instalarEv.prompt();
    try{await instalarEv.userChoice;}catch{ /* el usuario cerró el aviso */ }
    setInstalarEv(null);
  };
  const ocultarInstalar=()=>{setInstalarOculto(true);try{localStorage.setItem('aldia_instalar','1');}catch{ /* sin almacenamiento */ }};
  const cerrarPista=()=>{setPista(false);try{localStorage.setItem('aldia_pista','1');}catch{ /* sin almacenamiento */ }};
  const [errorMsg,setErrorMsg]=useState('');
  const [nombreExtra,setNombreExtra]=useState('');
  const [fotoPerfil,setFotoPerfil]=useState('');
  const [busquedaHist,setBusquedaHist]=useState('');
  const [filtroHist,setFiltroHist]=useState('todos');
  const [menuHist,setMenuHist]=useState(false);
  const [filtrosHist,setFiltrosHist]=useState(false);
  const [periodoHist,setPeriodoHist]=useState('todo'); // hoy | semana | mes | todo
  const [catHist,setCatHist]=useState('todas');
  const [limiteHist,setLimiteHist]=useState(30);
  const [accionHist,setAccionHist]=useState(null);
  const [accionProd,setAccionProd]=useState(null);
  const [avisos,setAvisos]=useState(false);
  const [recetaIdx,setRecetaIdx]=useState(0);
  const carruselRef=useRef(null);
  const [toast,setToast]=useState(null);
  const toastTimer=useRef(null);
  const [tick,setTick]=useState(0);
  const [sinConexion,setSinConexion]=useState(()=>typeof navigator!=='undefined'&&navigator.onLine===false);

  // Aviso cuando el dispositivo no tiene internet
  useEffect(()=>{
    const alCambiar=()=>setSinConexion(navigator.onLine===false);
    window.addEventListener('online',alCambiar);
    window.addEventListener('offline',alCambiar);
    return()=>{window.removeEventListener('online',alCambiar);window.removeEventListener('offline',alCambiar);};
  },[]);

  // Vuelve a calcular los días al volver a la app o al pasar la medianoche
  useEffect(()=>{
    const refrescar=()=>setTick(t=>t+1);
    const alVolver=()=>{if(document.visibilityState==='visible')refrescar();};
    document.addEventListener('visibilitychange',alVolver);
    const ahora=new Date();
    const medianoche=new Date(ahora);
    medianoche.setHours(24,0,5,0);
    const id=setTimeout(refrescar,medianoche-ahora);
    return()=>{document.removeEventListener('visibilitychange',alVolver);clearTimeout(id);};
  },[tick]);

  // Aviso inferior con opción de deshacer
  const avisar=(texto,deshacer)=>{
    clearTimeout(toastTimer.current);
    setToast({texto,deshacer});
    toastTimer.current=setTimeout(()=>setToast(null),6000);
  };
  const [recetaAbierta,setRecetaAbierta]=useState(null);
  const [prefs,setPrefs]=useState({alertaDefecto:7,correo:true});
  const correoEnviadoHoy=useRef(false);

  useEffect(()=>{
    const unsub=onAuthStateChanged(auth,(user)=>{
      setUsuario(user);setCargando(false);
      // La pantalla de carga se muestra al menos ~1,2 s desde que abrió la app, para que se alcance a ver la animación
      let porTema=false;
      try{porTema=sessionStorage.getItem('recarga_tema')==='1';sessionStorage.removeItem('recarga_tema');}catch(e){}
      const espera=porTema?0:Math.max(300,1200-(typeof performance!=='undefined'?performance.now():0));
      setTimeout(()=>{if(window.__hideSplash)window.__hideSplash();},espera);
    });
    return()=>unsub();
  },[]);

  // Verificar si es usuario nuevo directamente desde Firestore
  useEffect(()=>{
    if(!usuario){setCheckingNuevo(false);return;}
    const q=query(collection(db,"productos"),where("uid","==",usuario.uid),limit(1));
    getDocs(q).then(snap=>{
      setEsUsuarioNuevo(snap.empty);
      setCheckingNuevo(false);
    }).catch(()=>{setEsUsuarioNuevo(false);setCheckingNuevo(false);});
  },[usuario]);

  const hogar=useHogar(usuario,nombreExtra||(usuario&&usuario.displayName)||'');

  useEffect(()=>{
    if(!usuario||!hogar.listo)return;
    setProductosListos(false);
    // Productos del hogar activo. En el hogar personal también se leen tus propios productos por uid (los antiguos sin hogarId),
    // así nunca se pierde nada de vista aunque la migración tarde o falle.
    const personal=hogar.hogarId===usuario.uid;
    let delHogar=null,antiguos=personal?null:[];
    const procesar=()=>{
      if(delHogar===null&&antiguos===null)return;
      const mapa=new Map();
      [...(delHogar||[]),...(antiguos||[])].forEach(d=>mapa.set(d.id,{id:d.id,...d.data()}));
      const prods=[...mapa.values()];
      setProducts(prods);setListKey(k=>k+1);setProductosListos(true);
      if(prods.length>0) setEsUsuarioNuevo(false);
      let correoActivo=true;
      try{
        const raw=localStorage.getItem(`prefs_${usuario.uid}`);
        if(raw&&JSON.parse(raw).correo===false)correoActivo=false;
      }catch(e){}
      let yaEnviado=false;
      try{yaEnviado=localStorage.getItem(`correo_${usuario.uid}`)===fechaEn(0);}catch{ /* sin almacenamiento */ }
      if(!correoEnviadoHoy.current&&correoActivo&&!yaEnviado&&usuario.emailVerified&&usuario.email){
        const urgentes=prods.filter(p=>!p.estado&&(status(p)==='expired'||status(p)==='danger'||status(p)==='warn'));
        if(urgentes.length>0){
          correoEnviadoHoy.current=true;
          const lista=urgentes.map(p=>`• ${p.name} (${p.cat}) — ${daysLabel(daysUntil(p.exp))}`).join('\n');
          emailjs.send(EMAILJS_SERVICE,EMAILJS_TEMPLATE,{to_email:usuario.email,nombre:usuario.displayName||usuario.email,lista_productos:lista},EMAILJS_KEY)
            .then(()=>{try{localStorage.setItem(`correo_${usuario.uid}`,fechaEn(0));}catch{ /* sin almacenamiento */ }setCorreoEnviado(true);setTimeout(()=>setCorreoEnviado(false),5000);})
            .catch(e=>console.error(e));
        }
      }
    };
    const falla1=(e)=>{console.error(e);if(delHogar===null)delHogar=[];procesar();};
    const unsub1=onSnapshot(query(collection(db,"productos"),where("hogarId","==",hogar.hogarId)),(snap)=>{delHogar=snap.docs;procesar();},falla1);
    let unsub2=()=>{};
    if(personal){
      unsub2=onSnapshot(query(collection(db,"productos"),where("uid","==",usuario.uid)),(snap)=>{antiguos=snap.docs.filter(d=>{const h=d.data().hogarId;return !h||h===usuario.uid;});procesar();},(e)=>{console.error(e);if(antiguos===null)antiguos=[];procesar();});
    }
    return()=>{unsub1();unsub2();};
  },[usuario,hogar.listo,hogar.hogarId]);

  useEffect(()=>{
    if(!usuario)return;
    try{
      const m=parseFloat(localStorage.getItem(`meta_${usuario.uid}`));
      if(Number.isFinite(m)&&m>0&&m<1e9)setMeta(m);
    }catch{ /* sin almacenamiento */ }
  },[usuario]);

  useEffect(()=>{
    if(!usuario)return;
    try{
      const raw=localStorage.getItem(`prefs_${usuario.uid}`);
      if(raw){
        const g=JSON.parse(raw);
        const limpio={};
        if(Number.isFinite(g.alertaDefecto))limpio.alertaDefecto=g.alertaDefecto;
        if(typeof g.correo==='boolean')limpio.correo=g.correo;
        if(g.alertasCat&&typeof g.alertasCat==='object')limpio.alertasCat=g.alertasCat;
        setPrefs(p=>({...p,...limpio}));
      }
    }catch(e){}
  },[usuario]);

  // Foto de perfil guardada en Firestore (colección "perfiles")
  useEffect(()=>{
    if(!usuario){setFotoPerfil('');return;}
    const unsub=onSnapshot(doc(db,"perfiles",usuario.uid),(snap)=>{
      setFotoPerfil(snap.exists()?(snap.data().foto||''):'');
    },(e)=>console.error(e));
    return()=>unsub();
  },[usuario]);

  const guardarMeta=()=>{
    const valor=parseFloat(valorMeta);
    if(!Number.isFinite(valor)||valor<=0||valor>=1e9)return;
    setMeta(valor);try{localStorage.setItem(`meta_${usuario.uid}`,valor);}catch{ /* sin almacenamiento */ }
    setEditandoMeta(false);setValorMeta('');
  };

  const onScanResult=({nombre,cantidad,categoria,categoriaSegura,barcode,error})=>{
    setScanner(false);
    if(nombre){
      // El código queda guardado con el producto: la próxima vez se reconoce con tus datos
      setForm(f=>({...f,name:nombre,qty:f.qty||cantidad||'',barcode}));
      if(categoria)cambiarCategoria(categoria);
      const partes=[];
      if(cantidad)partes.push(`cantidad ${cantidad}`);
      partes.push(categoria?(categoriaSegura?`categoría ${categoria}`:`categoría sugerida ${categoria}, revísala`):'elige la categoría');
      setScanMsg(`✓ Producto encontrado: ${nombre} (${partes.join(', ')})`);
    }
    else if(error)setScanMsg('No se pudo consultar el producto. Revisa tu conexión o escribe el nombre.');
    else{
      setForm(f=>({...f,barcode}));
      setScanMsg(`Código ${barcode} no encontrado. Escribe el nombre: la próxima vez la app lo recordará.`);
    }
    setTimeout(()=>setScanMsg(''),7000);
  };

  // Botón y gesto "atrás" del teléfono: cada pantalla u hoja abierta ocupa una entrada del historial,
  // así "atrás" cierra la capa de arriba y solo sale de la app cuando no queda nada abierto.
  const pilaRef=useRef(0);
  const ignorarPop=useRef(0);
  const cerrarCapaRef=useRef(()=>{});
  const vistaCategoria=tab==='home'&&(filtro!=='Todos'||!!filtroEstado||!!busqueda||verTodos);
  const nivelAtras=[scanner,compartir,!!recetaAbierta,!!accionHist,!!accionProd,menuHist,filtrosHist,avisos,menuAbierto,pantalla==='form',vistaCategoria,tab!=='home'].filter(Boolean).length;
  cerrarCapaRef.current=()=>{
    if(scanner)setScanner(false);
    else if(compartir)setCompartir(false);
    else if(recetaAbierta)setRecetaAbierta(null);
    else if(accionHist)setAccionHist(null);
    else if(accionProd)setAccionProd(null);
    else if(menuHist)setMenuHist(false);
    else if(filtrosHist)setFiltrosHist(false);
    else if(avisos)setAvisos(false);
    else if(menuAbierto)setMenuAbierto(false);
    else if(pantalla==='form')setPantalla('');
    else if(vistaCategoria){setFiltro('Todos');setFiltroEstado(null);setBusqueda('');setVerTodos(false);}
    else if(tab!=='home')setTab('home');
  };
  useEffect(()=>{
    const dif=nivelAtras-pilaRef.current;
    if(dif>0){
      for(let i=1;i<=dif;i++)window.history.pushState({al:pilaRef.current+i},'');
      pilaRef.current=nivelAtras;
    }else if(dif<0){
      ignorarPop.current+=1; // history.go(-n) dispara un solo popstate
      pilaRef.current=nivelAtras;
      window.history.go(dif);
    }
  },[nivelAtras]);
  useEffect(()=>{
    const alVolver=()=>{
      if(ignorarPop.current>0){ignorarPop.current-=1;return;}
      if(pilaRef.current>0){pilaRef.current-=1;cerrarCapaRef.current();}
    };
    window.addEventListener('popstate',alVolver);
    return()=>window.removeEventListener('popstate',alVolver);
  },[]);

  if(cargando||checkingNuevo) return <div style={{width:'100%',height:'100%',background:'var(--bg)'}}/>;
  if(!usuario) return <Login/>;

  const nombre=nombreExtra||usuario.displayName||(usuario.email||'').split('@')[0]||'Usuario';
  const nombreCorto=nombre.split(' ')[0];
  const iniciales=nombre.split(' ').slice(0,2).map(w=>w[0]).join('').toUpperCase().slice(0,2);
  const saludo=getSaludo();
  const foto=fotoPerfil||usuario.photoURL||'';

  const activos=products.filter(p=>!p.estado);
  const historial=products.filter(p=>p.estado==='consumido'||p.estado==='descartado');
  const descartados=products.filter(p=>p.estado==='descartado');
  const consumidos=products.filter(p=>p.estado==='consumido');
  const perdida=descartados.reduce((s,p)=>s+(parseFloat(p.precio)||0),0);
  const ahorro=consumidos.reduce((s,p)=>s+(parseFloat(p.precio)||0),0);
  const catsUsadas=[...new Set(historial.map(p=>p.cat))];
  const todosLosProductos=[...activos,...historial];
  const frecuentesCont={};
  todosLosProductos.forEach(p=>{const key=`${p.name}|||${p.cat}`;frecuentesCont[key]=(frecuentesCont[key]||0)+1;});
  const productosFrecuentes=Object.entries(frecuentesCont).sort((a,b)=>b[1]-a[1]).slice(0,10).map(([key])=>{const[name,cat]=key.split('|||');return{name,cat};});
  const catStats=CATS.map(cat=>{
    const dc=descartados.filter(p=>p.cat===cat);const cc=consumidos.filter(p=>p.cat===cat);
    const totalCat=dc.length+cc.length;const pctDesperdicio=totalCat>0?Math.round((dc.length/totalCat)*100):0;
    return{cat,descartados:dc.length,total:totalCat,pctDesperdicio,pérdidaCat:dc.reduce((s,p)=>s+(parseFloat(p.precio)||0),0)};
  }).filter(x=>x.descartados>0).sort((a,b)=>b.descartados-a.descartados);

  const hoyDate=new Date();const mesActual=hoyDate.getMonth();const añoActual=hoyDate.getFullYear();
  const inicioMesActual=new Date(añoActual,mesActual,1);
  const mesAnterior=mesActual===0?11:mesActual-1;const añoAnterior=mesActual===0?añoActual-1:añoActual;
  const inicioMesAnterior=new Date(añoAnterior,mesAnterior,1);const finMesAnterior=new Date(añoAnterior,mesAnterior+1,0);
  const descartadosActual=descartados.filter(p=>p.fechaEstado&&new Date(p.fechaEstado)>=inicioMesActual);
  const descartadosAnterior=descartados.filter(p=>p.fechaEstado&&new Date(p.fechaEstado)>=inicioMesAnterior&&new Date(p.fechaEstado)<=finMesAnterior);
  const pérdidaActual=descartadosActual.reduce((s,p)=>s+(parseFloat(p.precio)||0),0);
  const pérdidaAnterior=descartadosAnterior.reduce((s,p)=>s+(parseFloat(p.precio)||0),0);
  const cambioMesAMes=pérdidaAnterior>0?Math.round(((pérdidaActual-pérdidaAnterior)/pérdidaAnterior)*100):0;

  const dinero=n=>`$${Math.round(n).toLocaleString('es-CO')}`;
  const totalHist=consumidos.length+descartados.length;
  const pctAprov=totalHist>0?Math.round((consumidos.length/totalHist)*100):0;
  const ultimoDescarte=descartados.reduce((m,p)=>{const t=p.fechaEstado?new Date(p.fechaEstado).getTime():0;return t>m?t:m;},0);
  const rachaDias=ultimoDescarte?Math.floor((Date.now()-ultimoDescarte)/86400000):null;
  const consejos=[];
  if(catStats.length>0&&catStats[0].descartados>=2&&catStats[0].pctDesperdicio>30)consejos.push({t:`${catStats[0].cat}: botas el ${catStats[0].pctDesperdicio}% de lo que registras. Compra menos cantidad o revisa la fecha antes de comprar.`,k:'danger'});
  if(meta&&pérdidaActual>meta)consejos.push({t:`Vas ${dinero(pérdidaActual-meta)} por encima de tu meta. Consume primero lo que vence antes.`,k:'warn'});
  if(cambioMesAMes<0)consejos.push({t:`Este mes redujiste el desperdicio un ${Math.abs(cambioMesAMes)}% frente al mes anterior.`,k:'ok'});
  if(consumidos.length>0&&descartados.length===0)consejos.push({t:'Todavía no has botado ningún producto. Sigue así.',k:'ok'});
  else if(rachaDias!==null&&rachaDias>=3)consejos.push({t:`Llevas ${rachaDias} días sin botar ningún producto.`,k:'ok'});
  else if(consumidos.length>descartados.length)consejos.push({t:'Consumes más de lo que descartas. Buen ritmo.',k:'ok'});

  const expired=activos.filter(p=>status(p)==='expired').length;
  const danger=activos.filter(p=>status(p)==='danger').length;
  const warn=activos.filter(p=>status(p)==='warn').length;
  const ok=activos.filter(p=>status(p)==='ok').length;
  const resumenCats=[...new Set(activos.map(p=>p.cat))].map(c=>{
    const l=activos.filter(p=>p.cat===c);
    return {
      cat:c,total:l.length,
      venc:l.filter(p=>status(p)==='expired').length,
      pronto:l.filter(p=>status(p)==='danger'||status(p)==='warn').length,
      min:Math.min(...l.map(p=>daysUntil(p.exp))),
    };
  }).sort((a,b)=>a.min-b.min||a.cat.localeCompare(b.cat,'es'));
  const modoCategorias=filtro==='Todos'&&!filtroEstado&&!busqueda&&!verTodos;
  const volverCategorias=()=>{setFiltro('Todos');setFiltroEstado(null);setBusqueda('');setVerTodos(false);};
  const cumpleEstado=(p)=>{
    if(!filtroEstado)return true;
    const st=status(p);
    return filtroEstado==='vencidos'?st==='expired':filtroEstado==='porvencer'?(st==='danger'||st==='warn'):st==='ok';
  };
  const comparar={
    fecha:(x,y)=>daysUntil(x.exp)-daysUntil(y.exp),
    nombre:(x,y)=>x.name.localeCompare(y.name,'es'),
    categoria:(x,y)=>x.cat.localeCompare(y.cat,'es')||daysUntil(x.exp)-daysUntil(y.exp),
    reciente:(x,y)=>String(y.fechaCreacion||'').localeCompare(String(x.fechaCreacion||'')),
  }[orden];
  const filtered=activos.filter(p=>(filtro==='Todos'||p.cat===filtro)&&cumpleEstado(p)&&(!busqueda||p.name.toLowerCase().includes(busqueda.toLowerCase()))).sort(comparar);
  const nombreFiltroEstado={vencidos:'Vencidos',porvencer:'Por vencer',aldia:'Al día'}[filtroEstado];

  // Producto más urgente (vencido, por vencer pronto o dentro de su alerta)
  const destacados=activos.filter(p=>status(p)!=='ok').sort((a,b)=>daysUntil(a.exp)-daysUntil(b.exp));
  // Receta del día: usa primero lo que está por vencer; si no hay nada en alerta, lo que vence antes
  const EXCLUIR_RECETA=['Medicamentos','Limpieza','Bebidas','Cuidado personal','Mascotas','Bebé'];
  const comida=activos
    .filter(p=>daysUntil(p.exp)>=0&&!EXCLUIR_RECETA.includes(p.cat))
    .sort((a,b)=>daysUntil(a.exp)-daysUntil(b.exp));
  const comidaAlerta=comida.filter(p=>status(p)!=='ok');
  const hayAlertaComida=comidaAlerta.length>0;
  const sugerencias=hayAlertaComida?sugerirRecetas(comidaAlerta,6):[];
  const idxReceta=Math.min(recetaIdx,Math.max(0,sugerencias.length-1));

  const FRASES=activos.length===0
    ?[{t:'Empecemos',s:'Registra tu primer producto y lleva el control de lo que tienes en casa.'}]
    :[{t:'Todo en orden',s:'Tu despensa está al día. Sigue así.'},
      {t:'Buen trabajo',s:'Cada producto que aprovechas es dinero que ahorras.'},
      {t:'Todo bajo control',s:'Cuando algo esté por vencer, aquí te propondré una receta.'},
      {t:'Despensa al día',s:'Cocinar con lo que tienes es la mejor receta.'}];
  const diaLocal=Math.floor((Date.now()-new Date().getTimezoneOffset()*60000)/86400000);
  const fraseDia=FRASES[diaLocal%FRASES.length];
  // Estado general de la despensa: porcentaje de productos al día
  const nAlDia=activos.filter(p=>status(p)==='ok').length;
  const pctAlDia=activos.length?Math.round(nAlDia/activos.length*100):0;
  const anilloSalud=activos.length>0?(
    <div className="ad-hero-card__salud" role="img" aria-label={`${pctAlDia}% de tu despensa al día`}>
      <svg viewBox="0 0 88 88" aria-hidden="true">
        <circle cx="44" cy="44" r="36" className="ad-hero-card__salud-pista"/>
        <circle cx="44" cy="44" r="36" className="ad-hero-card__salud-arco" strokeDasharray={`${(226.2*pctAlDia/100).toFixed(1)} 226.2`} transform="rotate(-90 44 44)"/>
      </svg>
      <div><b>{pctAlDia}%</b><span>al día</span></div>
    </div>
  ):null;
  const tarjetaVerde=sugerencias.length>0?(
                    <section className="ad-hero-card" aria-label="Recetas sugeridas">
                      {anilloSalud}
                      <div className="ad-hero-card__top">
                        <span className="ad-hero-card__eyebrow">Recetas para aprovechar</span>
                                              </div>
                      <div className="ad-hero-card__slides" ref={carruselRef}
                        onScroll={e=>{const el=e.currentTarget;const i=Math.round(el.scrollLeft/el.clientWidth);if(i!==recetaIdx)setRecetaIdx(i);}}>
                        {sugerencias.map(sg=>(
                          <div key={sg.receta.id} className="ad-hero-card__slide">
                            <h2 className="ad-hero-card__title">{sg.receta.n}</h2>
                            <p className="ad-hero-card__sub">
                              {sg.productos.slice(0,3).map(p=>`${p.name.toLowerCase()} (${daysLabel(daysUntil(p.exp))})`).join(', ')}{sg.productos.length>3?` y ${sg.productos.length-3} más`:''} · {sg.receta.min} min
                            </p>
                          </div>
                        ))}
                      </div>
                      <div className="ad-hero-card__actions">
                        <button className="ad-hero-card__btn" onClick={()=>setRecetaAbierta(sugerencias[idxReceta])}>Ver receta</button>
                        {sugerencias.length>1&&(
                          <div className="ad-hero-card__dots" role="group" aria-label="Elegir receta">
                            {sugerencias.map((sg,i)=>(
                              <button key={sg.receta.id} className={`ad-hero-card__dotbtn${i===idxReceta?' is-on':''}`} aria-label={`Receta ${i+1}: ${sg.receta.n}`}
                                onClick={()=>{const el=carruselRef.current;if(el)el.scrollTo({left:i*el.clientWidth,behavior:'smooth'});}}/>
                            ))}
                          </div>
                        )}
                      </div>
                    </section>
                  ):(
                    <section className="ad-hero-card ad-hero-card--frase" aria-label="Mensaje del día">
                      {anilloSalud}
                      <div className="ad-hero-card__top">
                        <span className="ad-hero-card__eyebrow">Para hoy</span>
                      </div>
                      <h2 className="ad-hero-card__title">{fraseDia.t}</h2>
                      <p className="ad-hero-card__sub">{fraseDia.s}</p>
                    </section>
                  );

  const hoy0=new Date();hoy0.setHours(0,0,0,0);
  const diasAtras=(p)=>p.fechaEstado?Math.floor((hoy0-new Date(new Date(p.fechaEstado).setHours(0,0,0,0)))/86400000):9999;
  const enPeriodo=(p)=>{const d=diasAtras(p);return periodoHist==='hoy'?d<=0:periodoHist==='semana'?d<=6:periodoHist==='mes'?d<=29:true;};
  const semanaHist=historial.filter(p=>diasAtras(p)<=6);
  const semanaOk=semanaHist.filter(p=>p.estado==='consumido');
  const semanaSalvado=semanaOk.reduce((t,p)=>t+(parseFloat(p.precio)||0),0);
  const histFiltrado=[...historial]
    .filter(enPeriodo)
    .filter(p=>filtroHist==='todos'||p.estado===filtroHist)
    .filter(p=>catHist==='todas'||p.cat===catHist)
    .filter(p=>!busquedaHist||p.name.toLowerCase().includes(busquedaHist.toLowerCase()))
    .sort((a,b)=>new Date(b.fechaEstado)-new Date(a.fechaEstado));
  const histVisible=histFiltrado.slice(0,limiteHist);
  const catsHist=[...new Set(historial.map(p=>p.cat))].sort((a,b)=>a.localeCompare(b,'es'));
  const exportarHistorial=()=>{
    // CSV que abre Excel y Hojas de cálculo; se neutralizan celdas que empiezan con = + - @
    const celda=v=>{let t=String(v??'');if(/^[=+\-@]/.test(t))t="'"+t;return `"${t.replace(/"/g,'""')}"`;};
    const filas=[['Producto','Categoría','Cantidad','Precio','Estado','Vencía','Fecha']].concat(histFiltrado.map(p=>[p.name,p.cat,p.qty||'',p.precio||'',p.estado==='consumido'?'Consumido':'Descartado',p.exp||'',p.fechaEstado?p.fechaEstado.slice(0,10):'']));
    const csv='\ufeff'+filas.map(f=>f.map(celda).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download=`historial-al-dia-${fechaEn(0)}.csv`;document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const gruposHist=histVisible.reduce((acc,p)=>{
    const d=p.fechaEstado?new Date(p.fechaEstado):null;
    const dd=diasAtras(p);
    const clave=!d?'sin':dd<=0?'hoy':dd===1?'ayer':dd<=6?'semana':`${d.getFullYear()}-${d.getMonth()}`;
    const titulo=!d?'Sin fecha':dd<=0?'Hoy':dd===1?'Ayer':dd<=6?'Esta semana':d.toLocaleDateString('es-CO',{month:'long',year:'numeric'});
    const g=acc.find(x=>x.clave===clave);
    if(g)g.items.push(p);else acc.push({clave,titulo,items:[p]});
    return acc;
  },[]);

  const porMes=MESES_CORTOS.map(lbl=>({lbl,c:0,d:0}));
  historial.forEach(p=>{
    if(!p.fechaEstado)return;
    const f=new Date(p.fechaEstado);
    if(f.getFullYear()!==añoActual)return;
    if(p.estado==='consumido')porMes[f.getMonth()].c++;
    else porMes[f.getMonth()].d++;
  });
  const maxMes=Math.max(1,...porMes.map(m=>Math.max(m.c,m.d)));

  const abrirNuevo=(catInicial)=>{setEditId(null);setAlertaManual(false);setForm({name:'',cat:catInicial||'Lácteos',exp:'',qty:'',alert:alertaDe(catInicial||'Lácteos',prefs),precio:''});setScanMsg('');setMsgFecha('');setFechasAlt([]);setErrorMsg('');setPantalla('form');};
  // Abre el formulario con los datos de un producto del historial; solo falta la nueva fecha
  const comprarDeNuevo=(p)=>{setEditId(null);setAlertaManual(false);setForm({name:p.name,cat:p.cat,exp:'',qty:p.qty||'',alert:alertaDe(p.cat,prefs),precio:p.precio||'',...(p.barcode?{barcode:p.barcode}:{})});setScanMsg('');setMsgFecha('');setFechasAlt([]);setErrorMsg('');setPantalla('form');};
  // En un producto nuevo, la alerta sigue a la categoría mientras la persona no la cambie
  const cambiarCategoria=(cat)=>setForm(f=>({...f,cat,alert:(editId||alertaManual)?f.alert:alertaDe(cat,prefs)}));
  const abrirEditar=(p)=>{setEditId(p.id);setForm({name:p.name,cat:p.cat,exp:p.exp,qty:p.qty||'',alert:p.alert,precio:p.precio||''});setScanMsg('');setMsgFecha('');setFechasAlt([]);setErrorMsg('');setPantalla('form');};

  const actualizarPrefs=(cambios)=>{
    const nuevas={...prefs,...cambios};
    setPrefs(nuevas);
    try{localStorage.setItem(`prefs_${usuario.uid}`,JSON.stringify(nuevas));}catch(e){}
  };

  // Muestra un mensaje visible cuando Firestore rechaza una operación
  const falla=(e,que)=>{
    console.error(e);
    const codigo=e&&e.code?` (${e.code})`:'';
    setErrorMsg(`No se pudo ${que}${codigo}. Revisa tu conexión e inténtalo de nuevo.`);
    setTimeout(()=>setErrorMsg(''),10000);
  };

  // Las escrituras no esperan la respuesta del servidor: la pantalla vuelve al inicio
  // enseguida y Firestore sincroniza en segundo plano (también sin conexión).
  // Lee la fecha de vencimiento de una foto del empaque (todo en el dispositivo)
  const leerFechaFoto=async(e)=>{
    const archivo=e.target.files&&e.target.files[0];
    e.target.value='';
    if(!archivo)return;
    setLeyendoFecha(true);setMsgFecha('');setFechasAlt([]);
    try{
      const {leerFechaDeImagen}=await import('./leerFecha');
      const r=await leerFechaDeImagen(archivo);
      if(r.fechas.length){
        setForm(f=>({...f,exp:r.fechas[0].iso}));
        setFechasAlt(r.fechas.slice(1,3).map(x=>x.iso));
        setMsgFecha(`✓ Fecha detectada: ${fechaLegible(r.fechas[0].iso)}. Revísala antes de guardar.`);
      }else{
        setMsgFecha('No pude leer una fecha. Prueba con más luz, la fecha centrada y sin reflejos, o escríbela a mano.');
      }
    }catch(err){
      console.error(err);
      setMsgFecha('No se pudo abrir el lector de fechas. Escríbela a mano.');
    }finally{setLeyendoFecha(false);}
  };

  const guardar=(otro=false)=>{
    if(!form.name.trim()){setErrorMsg('Escribe el nombre del producto.');return;}
    if(!form.exp){setErrorMsg('Elige la fecha de vencimiento.');return;}
    setErrorMsg('');
    const datos={...form,name:form.name.trim()};
    if(datos.barcode)recordarProducto(datos.barcode,{nombre:datos.name,categoria:datos.cat,cantidad:datos.qty});
    const op=editId
      ?updateDoc(doc(db,"productos",editId),datos)
      :addDoc(collection(db,"productos"),{...datos,uid:usuario.uid,hogarId:hogar.hogarId||usuario.uid,estado:null,fechaCreacion:new Date().toISOString()});
    op.catch(e=>falla(e,'guardar el producto'));
    if(otro&&!editId){
      // Se queda en el formulario con la misma categoría para registrar el siguiente
      setForm({name:'',cat:datos.cat,exp:'',qty:'',alert:alertaDe(datos.cat,prefs),precio:''});
      setAlertaManual(false);setScanMsg('');setMsgFecha('');setFechasAlt([]);
      avisar(`Guardado: ${datos.name}`);
      try{window.scrollTo({top:0});document.querySelector('.ad-screen')?.scrollTo?.({top:0});}catch{ /* sin desplazamiento */ }
      return;
    }
    setFiltro('Todos');setBusqueda('');setVerTodos(false);
    if(!editId){setCatNueva(datos.cat);setTimeout(()=>setCatNueva(''),1800);avisar(`Agregado: ${datos.name}`);}
    setTab('home');setPantalla('');
  };

  const marcarEstado=(estado)=>{
    marcarProducto(editId,estado);
    setTab('home');setPantalla('');
  };

  // Marcar un producto directamente desde la tarjeta de inicio ("Ya la usé" / "Botar")
  const marcarProducto=(id,estado)=>{
    const p=products.find(x=>x.id===id);
    updateDoc(doc(db,"productos",id),{estado,fechaEstado:new Date().toISOString()}).catch(e=>falla(e,'actualizar el producto'));
    if(p)avisar(`${p.name}: ${estado==='consumido'?'marcado como consumido':'marcado como descartado'}`,()=>updateDoc(doc(db,"productos",id),{estado:null,fechaEstado:null}).catch(e=>falla(e,'deshacer el cambio')));
  };

  const agregarEjemplo=(ej)=>{
    addDoc(collection(db,"productos"),{name:ej.name,cat:ej.cat,exp:ej.exp,qty:'',alert:alertaDe(ej.cat,prefs),precio:'',uid:usuario.uid,hogarId:hogar.hogarId||usuario.uid,estado:null,fechaCreacion:new Date().toISOString()}).catch(e=>falla(e,'agregar el ejemplo'));
  };

  const eliminar=()=>{
    eliminarProducto(editId);
    setTab('home');setPantalla('');
  };

  // Eliminar un producto activo directamente desde la lista (sin abrir el formulario)
  // Cambia la alerta de los productos activos según los valores de su categoría
  const aplicarAlertas=()=>{
    const cambios=activos.filter(p=>p.alert!==alertaDe(p.cat,prefs));
    if(!cambios.length){avisar('Tus productos ya tienen esas alertas');return;}
    if(!window.confirm(`¿Cambiar la alerta de ${cambios.length} producto${cambios.length!==1?'s':''} según su categoría?`))return;
    cambios.forEach(p=>updateDoc(doc(db,"productos",p.id),{alert:alertaDe(p.cat,prefs)}).catch(e=>falla(e,'actualizar las alertas')));
    avisar(`Alertas actualizadas en ${cambios.length} producto${cambios.length!==1?'s':''}`);
  };

  const eliminarProducto=(id)=>{
    const p=products.find(x=>x.id===id);
    if(!p)return;
    const datos={...p};
    delete datos.id;
    deleteDoc(doc(db,"productos",id)).catch(e=>falla(e,'eliminar el producto'));
    avisar(`${p.name} eliminado`,()=>setDoc(doc(db,"productos",id),datos).catch(e=>falla(e,'restaurar el producto')));
  };

  // Aviso visible cuando una operación del historial falla
  const fallaAviso=(e,que)=>{console.error(e);avisar(`No se pudo ${que}. Revisa tu conexión e inténtalo de nuevo.`);};

  const eliminarDelHistorial=async(id)=>{
    if(!window.confirm('¿Eliminar este producto del historial?'))return;
    try{await deleteDoc(doc(db,"productos",id));}catch(e){fallaAviso(e,'eliminar el producto');}
  };

  const eliminarTodoHistorial=async()=>{
    if(!window.confirm(`¿Eliminar todo el historial? (${historial.length} productos)`))return;
    try{
      // Firestore acepta hasta 500 operaciones por lote: se borra por tandas
      for(let i=0;i<historial.length;i+=400){
        const batch=writeBatch(db);
        historial.slice(i,i+400).forEach(p=>batch.delete(doc(db,"productos",p.id)));
        await batch.commit();
      }
    }catch(e){fallaAviso(e,'borrar el historial');}
  };

  const restaurar=async(id)=>{
    try{await updateDoc(doc(db,"productos",id),{estado:null,fechaEstado:null});}catch(e){fallaAviso(e,'restaurar el producto');}
  };

  const navbar=(
    <Navbar
      tab={tab}
      cuenta={menuAbierto}
      foto={foto}
      onTab={(id)=>{setTab(id);setPantalla('');setMenuAbierto(false);}}
      onAdd={()=>{setMenuAbierto(false);abrirNuevo();}}
      onCuenta={()=>setMenuAbierto(true)}
    />
  );

  const cuentaSheet=menuAbierto&&(
    <CuentaSheet saludo={saludo} usuario={usuario} nombre={nombre} iniciales={iniciales} foto={foto} fotoPropia={!!fotoPerfil} prefs={prefs} onPrefs={actualizarPrefs} onAplicarAlertas={aplicarAlertas} numActivos={activos.length} onNombre={setNombreExtra} hogarCtx={hogar} productos={products} onClose={()=>setMenuAbierto(false)} onLogout={async()=>{setMenuAbierto(false);try{await signOut(auth);}catch(e){console.error(e);}await limpiarDatosLocales();window.location.reload();}}/>
  );

  if(pantalla==='form') return (
    <>
      {scanner&&<Suspense fallback={null}><Scanner onResult={onScanResult} onClose={()=>setScanner(false)}/></Suspense>}
      {cuentaSheet}
      {toast&&(
        <div className="ad-toast" role="status">
          <span>{toast.texto}</span>
        </div>
      )}
      <div className="ad-screen">
        <header className="ad-hero ad-hero--sm">
          <div className="ad-hero-row">
            <button className="ad-hero-btn" onClick={()=>setPantalla('')} aria-label="Volver">←</button>
            <h1 className="ad-title" style={{fontSize:'1.375rem'}}>{editId?'Editar producto':'Nuevo producto'}</h1>
            {!editId&&<button className="ad-hero-btn" style={{marginLeft:'auto'}} onClick={()=>setScanner(true)} aria-label="Escanear código de barras">{Ico.camera}</button>}
          </div>
        </header>
        <div className="ad-overlap ad-stack">
          {!editId&&productosFrecuentes.length>0&&(
            <div className="ad-freq">
              <p className="ad-eyebrow">Productos frecuentes</p>
              <div className="ad-freq__row">
                {productosFrecuentes.map((p,i)=>(
                  <button key={i} className="ad-chip" onClick={()=>{setForm(f=>({...f,name:p.name}));cambiarCategoria(p.cat);}}>{p.name}</button>
                ))}
              </div>
            </div>
          )}
          {scanMsg&&<div className={`ad-note${scanMsg.startsWith('✓')?'':' ad-note--warn'}`}>{scanMsg}</div>}
          {errorMsg&&<div className="ad-note ad-note--danger" role="alert">{errorMsg}</div>}
          <div className="ad-card" style={{overflow:'hidden'}}>
            <label className="ad-field"><span className="ad-field__label">Nombre</span>
              <input list="nombresSugeridos" maxLength={120} value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Ej: Leche entera"/>
              <datalist id="nombresSugeridos">{todosLosProductos.map((p,i)=><option key={i} value={p.name}/>)}</datalist>
            </label>
            <div className="ad-field"><span className="ad-field__label">Categoría</span>
              <div className="ad-catgrid" role="radiogroup" aria-label="Categoría">
                {(masCats||!CATS_RAPIDAS.includes(form.cat)?CATS:CATS_RAPIDAS).map(c=>(
                  <button type="button" key={c} role="radio" aria-checked={form.cat===c} className={`ad-catopt${form.cat===c?' is-on':''}`} onClick={()=>cambiarCategoria(c)}>
                    <TileCat cat={c} size={40} libre/><span>{c}</span>
                  </button>
                ))}
                {!masCats&&CATS_RAPIDAS.includes(form.cat)&&(
                  <button type="button" className="ad-catopt" onClick={()=>setMasCats(true)}>
                    <span className="ad-tile ad-tile--mas" style={{width:40,height:40}}>+</span><span>Más</span>
                  </button>
                )}
              </div>
            </div>
            <div className="ad-field">
              <div className="ad-field__row">
                <span className="ad-field__label">Fecha de vencimiento</span>
                <button type="button" className="ad-ocrbtn" onClick={()=>fotoFechaRef.current&&fotoFechaRef.current.click()} disabled={leyendoFecha}>
                  {Ico.escanear}{leyendoFecha?'Leyendo…':'Leer fecha'}
                </button>
              </div>
              <input type="date" aria-label="Fecha de vencimiento" value={form.exp} onChange={e=>{setForm({...form,exp:e.target.value});setMsgFecha('');setFechasAlt([]);}}/>
              <input ref={fotoFechaRef} type="file" accept="image/*" capture="environment" hidden onChange={leerFechaFoto}/>
            </div>
            {msgFecha&&<div className={`ad-note${msgFecha.startsWith('✓')?'':' ad-note--warn'}`} role="status" style={{margin:'10px 16px 4px'}}>{msgFecha}</div>}
            {fechasAlt.length>0&&(
              <div className="ad-filters" role="group" aria-label="Otras fechas encontradas" style={{padding:'0 16px'}}>
                <span className="ad-muted" style={{alignSelf:'center',fontSize:'.8125rem'}}>¿Es otra?</span>
                {fechasAlt.map(iso=><button type="button" key={iso} className="ad-chip" onClick={()=>{setForm(f=>({...f,exp:iso}));setFechasAlt([]);setMsgFecha(`✓ Fecha elegida: ${fechaLegible(iso)}.`);}}>{fechaLegible(iso)}</button>)}
              </div>
            )}
            {!form.exp&&VIDA_UTIL[form.cat]&&(
              <button type="button" className="ad-suggest" onClick={()=>setForm(f=>({...f,exp:fechaEn(VIDA_UTIL[f.cat])}))}>
                Sugerido para {form.cat.toLowerCase()}: {textoVida(VIDA_UTIL[form.cat])} · <b>Usar</b>
              </button>
            )}
            <div className="ad-filters" role="group" aria-label="Fechas rápidas">
              {[['3 días',()=>fechaEn(3)],['1 semana',()=>fechaEn(7)],['2 semanas',()=>fechaEn(14)],['1 mes',()=>fechaEnMeses(1)],['3 meses',()=>fechaEnMeses(3)],['6 meses',()=>fechaEnMeses(6)],['1 año',()=>fechaEnMeses(12)]].map(([t,f])=>(
                <button type="button" key={t} className="ad-chip" aria-pressed={form.exp===f()} onClick={()=>setForm({...form,exp:f()})}>{t}</button>
              ))}
            </div>
            <label className="ad-field"><span className="ad-field__label">Cantidad / notas</span>
              <input maxLength={60} value={form.qty} onChange={e=>setForm({...form,qty:e.target.value})} placeholder="Ej: 2 botellas"/>
            </label>
            <label className="ad-field"><span className="ad-field__label">Precio (opcional)</span>
              <input type="number" min="0" max="100000000" value={form.precio} onChange={e=>setForm({...form,precio:e.target.value})} placeholder="Ej: 4500"/>
            </label>
            <label className="ad-field"><span className="ad-field__label">Alertar con anticipación</span>
              <select value={form.alert} onChange={e=>{setAlertaManual(true);setForm({...form,alert:parseInt(e.target.value)});}}>
                <option value={3}>3 días antes</option><option value={7}>7 días antes</option><option value={14}>14 días antes</option><option value={30}>30 días antes</option>
              </select>
              {!editId&&!alertaManual&&<span className="ad-muted" style={{fontSize:'.75rem'}}>Sugerido para {form.cat}. Puedes cambiarlo.</span>}
            </label>
          </div>
          <button className="ad-btn" style={{opacity:guardando?0.6:1}} onClick={()=>guardar()} disabled={guardando}>{guardando?'Guardando...':'Guardar'}</button>
          {!editId&&<button className="ad-btn ad-btn--ghost" onClick={()=>guardar(true)} disabled={guardando}>Guardar y agregar otro</button>}
          {editId&&(
            <div>
              <button className="ad-btn ad-btn--ghost" style={{opacity:guardando?0.6:1}} onClick={()=>marcarEstado('consumido')} disabled={guardando}>✓ Marcar como consumido</button>
              <button className="ad-btn ad-btn--ghost" style={{opacity:guardando?0.6:1}} onClick={()=>marcarEstado('descartado')} disabled={guardando}>Marcar como descartado</button>
              <button className="ad-btn ad-btn--danger" style={{opacity:guardando?0.6:1}} onClick={eliminar} disabled={guardando}>Eliminar producto</button>
            </div>
          )}
        </div>
      </div>
      {navbar}
    </>
  );

  return (
    <>
      {compartir&&<CompartirModal activos={activos} uid={usuario.uid} nombre={nombreCorto} onClose={()=>setCompartir(false)}/>}
      {recetaAbierta&&<RecetaSheet sug={recetaAbierta} onClose={()=>setRecetaAbierta(null)}/>}
      {toast&&(
        <div className="ad-toast" role="status">
          <span>{toast.texto}</span>
          {toast.deshacer&&<button onClick={()=>{toast.deshacer();setToast(null);}}>Deshacer</button>}
        </div>
      )}
      {avisos&&(
        <div className="ad-overlay" onClick={()=>setAvisos(false)}>
          <div className="ad-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-label="Avisos">
            <div className="ad-sheet__handle"/>
            <h2 className="ad-section" style={{margin:'0 0 4px'}}>Avisos</h2>
            <p className="ad-muted" style={{marginBottom:12}}>{destacados.length===0?'Todo está al día. No tienes avisos.':`${destacados.length} producto${destacados.length!==1?'s':''} necesita${destacados.length!==1?'n':''} tu atención`}</p>
            {destacados.map(p=>{const st=status(p);const d=daysUntil(p.exp);return(
              <div key={p.id} className="ad-avrow">
                <button className="ad-avrow__main" onClick={()=>{setAvisos(false);setAccionProd(p);}} aria-label={`Opciones de ${p.name}`}>
                  <span className="ad-avrow__name">{p.name}</span>
                  <span className={`ad-avrow__sub ad-avrow__sub--${st==='ok'?'ok':st==='warn'?'warn':'danger'}`}>{d<0?`Venció hace ${Math.abs(d)} día${Math.abs(d)>1?'s':''}`:d===0?'Vence hoy':d===1?'Vence mañana':`Vence en ${d} días`}</span>
                </button>
                <button className="ad-btn ad-btn--ghost ad-btn--sm" onClick={()=>marcarProducto(p.id,'consumido')}>Usé</button>
                <button className="ad-btn ad-btn--ghost ad-btn--sm" onClick={()=>marcarProducto(p.id,'descartado')}>Botar</button>
              </div>
            );})}
            <button className="ad-btn ad-btn--ghost" style={{marginTop:12}} onClick={()=>setAvisos(false)}>Cerrar</button>
          </div>
        </div>
      )}
      {accionProd&&(
        <div className="ad-overlay" onClick={()=>setAccionProd(null)}>
          <div className="ad-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-label="Opciones del producto">
            <div className="ad-sheet__handle"/>
            <h2 className="ad-section" style={{margin:'0 0 8px'}}>{accionProd.name}</h2>
            <button className="ad-sheet__row" onClick={()=>{marcarProducto(accionProd.id,'consumido');setAccionProd(null);}}>Marcar como consumido</button>
            <button className="ad-sheet__row" onClick={()=>{marcarProducto(accionProd.id,'descartado');setAccionProd(null);}}>Marcar como descartado</button>
            <button className="ad-sheet__row" onClick={()=>{abrirEditar(accionProd);setAccionProd(null);}}>Editar producto</button>
            <button className="ad-sheet__row ad-sheet__row--danger" onClick={()=>{eliminarProducto(accionProd.id);setAccionProd(null);}}>Eliminar producto</button>
            <button className="ad-sheet__row" onClick={()=>setAccionProd(null)}>Cancelar</button>
          </div>
        </div>
      )}
      {accionHist&&(
        <div className="ad-overlay" onClick={()=>setAccionHist(null)}>
          <div className="ad-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-label="Opciones del producto">
            <div className="ad-sheet__handle"/>
            <h2 className="ad-section" style={{margin:'0 0 8px'}}>{accionHist.name}</h2>
            <button className="ad-sheet__row" onClick={()=>{comprarDeNuevo(accionHist);setAccionHist(null);}}>Agregar de nuevo</button>
            <button className="ad-sheet__row" onClick={()=>{restaurar(accionHist.id);setAccionHist(null);}}>Restaurar a mi lista</button>
            <button className="ad-sheet__row ad-sheet__row--danger" onClick={()=>{eliminarDelHistorial(accionHist.id);setAccionHist(null);}}>Eliminar del historial</button>
            <button className="ad-sheet__row" onClick={()=>setAccionHist(null)}>Cancelar</button>
          </div>
        </div>
      )}
      {menuHist&&(
        <div className="ad-overlay" onClick={()=>setMenuHist(false)}>
          <div className="ad-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-label="Opciones del historial">
            <div className="ad-sheet__handle"/>
            <h2 className="ad-section" style={{margin:'0 0 8px'}}>Historial</h2>
            <button className="ad-sheet__row ad-sheet__row--danger" onClick={()=>{setMenuHist(false);eliminarTodoHistorial();}}>Borrar todo el historial</button>
            <button className="ad-sheet__row" onClick={()=>setMenuHist(false)}>Cancelar</button>
          </div>
        </div>
      )}
      {filtrosHist&&(
        <div className="ad-overlay" onClick={()=>setFiltrosHist(false)}>
          <div className="ad-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-label="Filtros del historial">
            <div className="ad-sheet__handle"/>
            <h2 className="ad-section" style={{margin:'0 0 12px'}}>Filtros</h2>
            <p className="ad-eyebrow">Período</p>
            <div className="ad-filopts" role="group" aria-label="Período">
              {[['todo','Todo'],['hoy','Hoy'],['semana','7 días'],['mes','30 días']].map(([k,t])=>(
                <button key={k} type="button" className="ad-chip" aria-pressed={periodoHist===k} onClick={()=>{setPeriodoHist(k);setLimiteHist(30);}}>{t}</button>
              ))}
            </div>
            <p className="ad-eyebrow" style={{marginTop:16}}>Categoría</p>
            <div className="ad-filopts" role="group" aria-label="Categoría">
              {[['todas','Todas'],...catsHist.map(c=>[c,c])].map(([k,t])=>(
                <button key={k} type="button" className="ad-chip" aria-pressed={catHist===k} onClick={()=>{setCatHist(k);setLimiteHist(30);}}>{t}</button>
              ))}
            </div>
            <div className="ad-filacts">
              <button className="ad-btn ad-btn--ghost" onClick={()=>{setPeriodoHist('todo');setCatHist('todas');setLimiteHist(30);}}>Limpiar</button>
              <button className="ad-btn" onClick={()=>setFiltrosHist(false)}>Ver {histFiltrado.length} producto{histFiltrado.length!==1?'s':''}</button>
            </div>
          </div>
        </div>
      )}
      {cuentaSheet}
      <div className="ad-screen" key={tab}>

        {tab==='home'&&(
          <>
            <header className="ad-hero ad-hero--home">
              <div className="ad-topbar">
                <div className="ad-who">
                  <LOGO/>
                  <div className="ad-who__txt"><small>{saludo}</small><b>{nombreCorto}</b></div>
                </div>
                <button className="ad-hero-btn ad-bell" onClick={()=>setAvisos(true)}
                  aria-label={destacados.length?`Avisos: ${destacados.length} producto${destacados.length!==1?'s':''} por atender`:'Avisos'}>
                  <BellIcon/>
                  {destacados.length>0&&<span className="ad-badge" aria-hidden="true">{destacados.length}</span>}
                </button>
              </div>
            </header>
            <div className="ad-overlap">
              {mostrarInstalar&&(
                <div className="ad-card ad-install" role="region" aria-label="Instalar la app">
                  <img src="/icon-192.png" width="40" height="40" alt="" className="ad-install__ico"/>
                  <div className="ad-install__t"><b>Instala Al Día</b><span>{instalarEv?'Ábrela como una app, sin abrir el navegador':'Toca Compartir y luego "Agregar a pantalla de inicio"'}</span></div>
                  {instalarEv&&<button className="ad-btn ad-btn--sm" style={{width:'auto'}} onClick={instalarApp}>Instalar</button>}
                  <button className="ad-install__x" aria-label="Ocultar este aviso" onClick={ocultarInstalar}>×</button>
                </div>
              )}
              {tarjetaVerde}
              {errorMsg&&<div className="ad-note ad-note--danger" role="alert" style={{marginBottom:10}}>{errorMsg}</div>}
              {sinConexion&&<div className="ad-note ad-note--warn" role="status" style={{marginBottom:10}}>Sin conexión. Ves tus datos guardados y los cambios se sincronizarán cuando vuelvas a tener internet.</div>}
              {correoEnviado&&<div className="ad-note" style={{marginBottom:10}}>Te enviamos un correo con los productos por vencer</div>}
              {activos.length===0?(
                esUsuarioNuevo
                  ?<div className="ad-card ad-pad"><EmptyStateNuevo onAgregar={()=>abrirNuevo()} onCategoria={cat=>abrirNuevo(cat)} onAgregarEjemplo={agregarEjemplo}/></div>
                  :<div className="ad-card ad-pad"><EmptyStateExistente onAgregar={()=>abrirNuevo()} catsUsadas={catsUsadas}/></div>
              ):(
                <>
                  <section className="ad-card ad-desp" aria-label="Estado de tu despensa">
                    <div className={`ad-desp__cnt${filtroEstado?' ad-desp--hay':''}`}>
                      {[['vencidos',expired,'danger','Vencidos'],['porvencer',danger+warn,'warn','Por vencer'],['aldia',ok,'ok','Al día']].map(([clave,cantidad,color,texto])=>(
                        <button key={clave} type="button" className={`ad-desp__b${filtroEstado===clave?' is-activo':''}`} aria-pressed={filtroEstado===clave}
                          aria-label={`${texto}: ${cantidad}. Toca para ${filtroEstado===clave?'quitar el filtro':'filtrar la lista'}`}
                          onClick={()=>setFiltroEstado(filtroEstado===clave?null:clave)}>
                          <span className={`ad-desp__n ad-stat__n--${color}`}>{cantidad}</span>
                          <span className="ad-desp__l"><i className={`ad-desp__dot ad-desp__dot--${color}`}/>{texto}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                  <div className="ad-sechead">
                    <h2 className="ad-section">{modoCategorias?'Categorías':'Mis productos'}</h2>
                    <div className="ad-sechead__r">
                      {modoCategorias&&<button className="ad-link" onClick={()=>setVerTodos(true)}>Ver todos</button>}
                      <button className="ad-sharebtn" aria-label="Compartir lista" onClick={()=>setCompartir(true)}><IcoCompartir/></button>
                    </div>
                  </div>
                  <div className="ad-toolbar">
                    <label className="ad-searchbox">{Ico.search}<input className="ad-search" value={busqueda} onChange={e=>setBusqueda(e.target.value)} placeholder="Buscar producto..." aria-label="Buscar producto"/></label>
                    {!modoCategorias&&(
                      <select className="ad-select-sm" aria-label="Ordenar productos" value={orden} onChange={e=>setOrden(e.target.value)}>
                        <option value="fecha">Vence primero</option>
                        <option value="nombre">Nombre</option>
                        <option value="reciente">Más recientes</option>
                      </select>
                    )}
                  </div>
                  {!productosListos?(
                    <div className="ad-catgrid2" aria-hidden="true">
                      {[0,1,2,3,4,5].map(i=><div key={i} className="ad-card ad-skel"/>)}
                    </div>
                  ):modoCategorias?(
                    <div className="ad-catgrid2">
                      {resumenCats.map(r=>(
                        <button key={r.cat} type="button" className={`ad-card ad-catcard${catNueva===r.cat?' is-nueva':''}`} onClick={()=>setFiltro(r.cat)} aria-label={`${r.cat}: ${r.total} producto${r.total!==1?'s':''}`}>
                          <ArtCat cat={r.cat} size={68} libre className="ad-catcard__art"/>
                          <span className="ad-catcard__name">{r.cat}</span>
                          <span className="ad-catcard__n">{r.total} producto{r.total!==1?'s':''}</span>
                          <span className={`ad-catcard__st ${r.venc?'is-d':r.pronto?'is-w':'is-o'}`}>
                            {r.venc?`${r.venc} vencido${r.venc!==1?'s':''}`:r.pronto?`${r.pronto} por vencer`:'Todo al día'}
                          </span>
                        </button>
                      ))}
                    </div>
                  ):(
                    <>
                      <div className="ad-listhead">
                        <button type="button" className="ad-hero-btn ad-listhead__back" aria-label="Volver a categorías" onClick={volverCategorias}>←</button>
                        {filtro!=='Todos'&&<ArtCat cat={filtro} size={52} libre/>}
                        <div>
                          <h3>{filtro!=='Todos'?filtro:filtroEstado?nombreFiltroEstado:busqueda?'Resultados':'Todos los productos'}</h3>
                          <span>{filtered.length} producto{filtered.length!==1?'s':''}</span>
                        </div>
                      </div>
                      {pista&&filtered.length>0&&(
                        <div className="ad-hint" role="note">
                          <span>Desliza una tarjeta: a la derecha para <b>Consumido</b>, a la izquierda para <b>Eliminar</b>.</span>
                          <button type="button" onClick={cerrarPista}>Entendido</button>
                        </div>
                      )}
                      <div key={listKey} className="ad-grid">
                        {filtered.length===0&&<div className="ad-card ad-pad ad-muted" style={{textAlign:'center'}}>Sin resultados.</div>}
                        {filtered.map((p,i)=><ProductCard key={p.id} p={p} index={i} agrego={hogar.compartido&&p.uid?(p.uid===usuario.uid?'Por ti':('Por '+hogar.nombreDe(p.uid))):''} onClick={()=>setAccionProd(p)} onConsumido={()=>marcarProducto(p.id,'consumido')} onEliminar={()=>eliminarProducto(p.id)}/>)}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </>
        )}

        {tab==='estadisticas'&&(
          <>
            <header className="ad-hero ad-hero--sm">
              <p className="ad-hello">Tu impacto</p>
              <h1 className="ad-title">Estadísticas</h1>
            </header>
            <div className="ad-overlap ad-stack">
              <section className="ad-hero-card" aria-label="Resumen de tu impacto">
                <div className="ad-hero-card__top">
                  <span className="ad-hero-card__eyebrow">Tu impacto</span>
                  {totalHist>0&&<span className="ad-hero-card__pill">{totalHist} producto{totalHist!==1?'s':''}</span>}
                </div>
                {totalHist>0&&(
                  <svg className="ad-hero-card__ring" viewBox="0 0 84 84" role="img" aria-label={`${pctAprov}% aprovechado`}>
                    <circle cx="42" cy="42" r="34" fill="none" stroke="rgba(255,255,255,.25)" strokeWidth="9"/>
                    <circle cx="42" cy="42" r="34" fill="none" stroke="#fff" strokeWidth="9" strokeLinecap="round" strokeDasharray={`${(213.6*Math.min(100,pctAprov)/100).toFixed(1)} 213.6`} transform="rotate(-90 42 42)"/>
                    <text x="42" y="48" textAnchor="middle" fill="#fff" fontSize="20" fontWeight="800">{pctAprov}%</text>
                  </svg>
                )}
                <h2 className="ad-hero-card__title">{totalHist>0?'Aprovechado':'Sin datos aún'}</h2>
                <p className="ad-hero-card__sub">{totalHist>0?`Consumiste ${consumidos.length} de ${totalHist} productos`:'Cuando uses o botes productos, tu impacto aparece aquí.'}</p>
                <div className="ad-hero-card__metrics">
                  <div><span>Dinero salvado</span><strong>{dinero(ahorro)}</strong></div>
                  <div><span>Dinero perdido</span><strong>{dinero(perdida)}</strong></div>
                </div>
              </section>
              <div className="ad-card ad-pad">
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
                  <p className="ad-eyebrow" style={{margin:0}}>Desperdicio de este mes</p>
                  <button className="ad-link" onClick={()=>{setEditandoMeta(!editandoMeta);setValorMeta(meta?meta.toString():'');}}>{editandoMeta?'Cancelar':meta?'Editar meta':'Definir meta'}</button>
                </div>
                {editandoMeta?(
                  <div style={{display:'flex',gap:8}}>
                    <input className="ad-search" style={{marginBottom:0,flex:1}} type="number" value={valorMeta} onChange={e=>setValorMeta(e.target.value)} placeholder="Máximo a perder al mes. Ej: 50000"/>
                    <button className="ad-btn ad-btn--sm" style={{width:'auto'}} onClick={guardarMeta}>Guardar</button>
                  </div>
                ):(
                  <>
                    <div className="ad-big" style={{fontSize:'1.75rem',color:meta&&pérdidaActual>meta?'var(--danger)':'var(--text)'}}>
                      {dinero(pérdidaActual)}{meta?<span className="ad-muted" style={{fontSize:'1rem',fontWeight:600}}> de {dinero(meta)}</span>:null}
                    </div>
                    {meta?(
                      <>
                        <div className={`ad-bar ad-bar--lg ${pérdidaActual<=meta?'':'ad-bar--danger'}`}><span style={{width:`${Math.min(100,(pérdidaActual/meta)*100)}%`,transition:'width 0.3s'}}/></div>
                        <p className="ad-muted" style={{marginTop:8}}>{pérdidaActual<=meta?`Te quedan ${dinero(meta-pérdidaActual)} para tu meta`:`Superaste tu meta por ${dinero(pérdidaActual-meta)}`}</p>
                      </>
                    ):<p className="ad-muted" style={{marginTop:6}}>Define una meta mensual para saber si vas bien.</p>}
                    <div className="ad-divider"/>
                    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12}}>
                      <span className="ad-muted">Mes anterior: {dinero(pérdidaAnterior)}</span>
                      {pérdidaAnterior>0&&<span className={`ad-pill ${cambioMesAMes<=0?'ad-pill--ok':'ad-pill--danger'}`}>{cambioMesAMes>0?'+':''}{cambioMesAMes}%</span>}
                    </div>
                  </>
                )}
              </div>
              <BarrasMensuales datos={porMes} max={maxMes} anio={añoActual}/>
              {catStats.length>0&&(
                <div className="ad-card ad-pad">
                  <p className="ad-eyebrow">Categorías con más desperdicios</p>
                  {catStats.map(c=>(
                    <div key={c.cat} style={{marginBottom:14}}>
                      <div style={{display:'flex',alignItems:'center',gap:10}}>
                        <TileCat cat={c.cat} size={36} libre/>
                        <div style={{flex:1}}>
                          <div style={{fontWeight:700}}>{c.cat}</div>
                          <div className="ad-muted" style={{fontSize:'.8125rem'}}>{c.descartados} descartados de {c.total} ({c.pctDesperdicio}%)</div>
                        </div>
                        <span style={{fontSize:'.875rem',color:'var(--warn-ink)',fontWeight:700}}>-${Math.round(c.pérdidaCat).toLocaleString('es-CO')}</span>
                      </div>
                      <div className={`ad-bar ${c.pctDesperdicio>50?'ad-bar--danger':c.pctDesperdicio>30?'ad-bar--warn':''}`}><span style={{width:`${c.pctDesperdicio}%`,transition:'width 0.3s'}}/></div>
                    </div>
                  ))}
                </div>
              )}
              {historial.length>0&&consejos.length>0&&(
                <div className="ad-card ad-pad">
                  <p className="ad-eyebrow">Consejos para ti</p>
                  <div style={{display:'flex',flexDirection:'column',gap:8}}>
                    {consejos.slice(0,3).map((c,i)=><div key={i} className={`ad-note${c.k==='danger'?' ad-note--danger':c.k==='warn'?' ad-note--warn':''}`}>{c.t}</div>)}
                  </div>
                </div>
              )}
              {historial.length===0&&<div className="ad-card ad-pad ad-muted" style={{textAlign:'center'}}>Aquí verás cuánto aprovechas y cuánto desperdicias. Empieza marcando productos como consumidos o descartados.</div>}
            </div>
          </>
        )}

        {tab==='historial'&&(
          <>
            <header className="ad-hero ad-hero--sm">
              <p className="ad-hello">Tu registro</p>
              <h1 className="ad-title">Historial</h1>
            </header>
            <div className="ad-overlap ad-stack">
              {semanaHist.length>0&&(
                <section className="ad-card ad-sum" aria-label="Resumen de la semana">
                  <div><span>Esta semana</span><b>Aprovechaste {semanaOk.length} de {semanaHist.length}</b></div>
                  {semanaSalvado>0&&<div className="ad-sum__r"><span>Salvado</span><b>{dinero(semanaSalvado)}</b></div>}
                </section>
              )}
              <div className="ad-seg" role="tablist" aria-label="Filtrar historial">
                {[['todos','Todos',historial.length],['consumido','Consumidos',consumidos.length],['descartado','Descartados',descartados.length]].map(([k,t,n])=>(
                  <button key={k} role="tab" aria-selected={filtroHist===k} className={`ad-seg__btn${filtroHist===k?' is-on':''}`} onClick={()=>{setFiltroHist(k);setLimiteHist(30);}}>{t} <span>{n}</span></button>
                ))}
              </div>
              <div className="ad-filrow">
                <label className="ad-searchbox">
                  {Ico.search}
                  <input className="ad-search" value={busquedaHist} onChange={e=>{setBusquedaHist(e.target.value);setLimiteHist(30);}} placeholder="Buscar en historial..." aria-label="Buscar en historial"/>
                </label>
                <button className={`ad-iconbtn${periodoHist!=='todo'||catHist!=='todas'?' is-on':''}`} aria-label="Filtros: período y categoría" onClick={()=>setFiltrosHist(true)}>{Ico.filtros}</button>
                <button className="ad-iconbtn" aria-label="Exportar historial a CSV" onClick={exportarHistorial} disabled={histFiltrado.length===0}>{Ico.exportar}</button>
              </div>
              {(periodoHist!=='todo'||catHist!=='todas')&&(
                <div className="ad-filchips" aria-label="Filtros activos">
                  {periodoHist!=='todo'&&<button className="ad-filchip" onClick={()=>{setPeriodoHist('todo');setLimiteHist(30);}}>{{hoy:'Hoy',semana:'7 días',mes:'30 días'}[periodoHist]} <span aria-hidden="true">×</span></button>}
                  {catHist!=='todas'&&<button className="ad-filchip" onClick={()=>{setCatHist('todas');setLimiteHist(30);}}>{catHist} <span aria-hidden="true">×</span></button>}
                </div>
              )}
              {historial.length>0&&(
                <div className="ad-sechead">
                  <p className="ad-eyebrow" style={{margin:0}}>{histFiltrado.length} producto{histFiltrado.length!==1?'s':''}</p>
                  <button className="ad-kebab" aria-label="Opciones del historial" onClick={()=>setMenuHist(true)}>⋮</button>
                </div>
              )}
              {historial.length===0&&<div className="ad-card ad-pad ad-muted" style={{textAlign:'center'}}>No hay productos en el historial aún.</div>}
              {historial.length>0&&histFiltrado.length===0&&<div className="ad-card ad-pad ad-muted" style={{textAlign:'center'}}>Sin resultados.</div>}
              {gruposHist.map(g=>(
                <div key={g.clave} className="ad-hgroup">
                  <p className="ad-eyebrow ad-hgroup__t">{g.titulo}</p>
                  {g.items.map(p=>(
                    <div key={p.id} className="ad-card ad-hrow">
                      <div style={{display:'flex',alignItems:'center',gap:12}}>
                        <div className="ad-item__body">
                          <div className="ad-item__name">{p.name}</div>
                          <div className="ad-muted" style={{fontSize:'.8125rem'}}>{p.cat}{p.precio?` • $${Number(p.precio).toLocaleString('es-CO')}`:''}</div>
                        </div>
                        <div style={{textAlign:'right',flex:'none'}}>
                          <span className={`ad-pill ${p.estado==='consumido'?'ad-pill--ok':'ad-pill--danger'}`}>{p.estado==='consumido'?'Consumido':'Descartado'}</span>
                          <div className="ad-muted" style={{fontSize:'.75rem',marginTop:4}}>{fechaCorta(p.fechaEstado)}</div>
                        </div>
                        <button className="ad-kebab" aria-label={`Más opciones de ${p.name}`} onClick={()=>setAccionHist(p)}>⋮</button>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
              {histFiltrado.length>limiteHist&&(
                <button type="button" className="ad-btn ad-btn--ghost" onClick={()=>setLimiteHist(l=>l+30)}>Ver más ({histFiltrado.length-limiteHist})</button>
              )}
            </div>
          </>
        )}
      </div>
      {navbar}
    </>
  );
}
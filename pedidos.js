/* =====================================================================
   PEDIDOS: salva os pedidos, o status e o cancelamento.
   ---------------------------------------------------------------------
   1) Enquanto FIREBASE_CONFIG estiver vazio, o site funciona em
      MODO DE TESTE: os pedidos ficam salvos só neste navegador.
      Serve para você testar o site e o painel (admin.html) no mesmo
      computador.
   2) Para funcionar de verdade (clientes em outros celulares), crie o
      projeto no Firebase e cole aqui a configuração dele
      (veja o passo a passo que o Claude te mandou).
   ===================================================================== */
const FIREBASE_CONFIG = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
};

/* Etapas do pedido, na ordem. Não mude os "id". Pode mudar os textos. */
const ETAPAS = [
  { id: "recebido", nome: "Recebido",          desc: "Recebemos seu pedido e vamos confirmar já já." },
  { id: "aceito",   nome: "Aceito",            desc: "Pedido confirmado! Já vai para a panela." },
  { id: "preparo",  nome: "Em preparo",        desc: "Sua feijoada está sendo preparada." },
  { id: "saiu",     nome: "Saiu para entrega", desc: "O entregador está a caminho." },
  { id: "entregue", nome: "Entregue",          desc: "Pedido entregue. Bom apetite!" }
];
const FINAIS = {
  cancelado: { nome: "Cancelado", desc: "Este pedido foi cancelado." },
  recusado:  { nome: "Não aceito", desc: "Não conseguimos atender este pedido. Fale com a gente no WhatsApp." }
};
/* Até qual etapa o cliente pode cancelar sozinho */
const PODE_CANCELAR = ["recebido", "aceito"];

(function () {
  const usarFirebase = !!FIREBASE_CONFIG.apiKey;
  const V = "10.12.2"; // versão do Firebase
  let fb = null;

  async function firebase() {
    if (fb) return fb;
    const [app, fs, auth] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`),
      import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`)
    ]);
    const a = app.initializeApp(FIREBASE_CONFIG);
    fb = { fs, auth, db: fs.getFirestore(a), au: auth.getAuth(a) };
    return fb;
  }

  /* ---------- Modo de teste (localStorage) ---------- */
  const CHAVE = "fj_pedidos_teste";
  const ouvintes = new Set();
  const lerTodos = () => { try { return JSON.parse(localStorage.getItem(CHAVE)) || {}; } catch { return {}; } };
  const gravarTodos = t => { localStorage.setItem(CHAVE, JSON.stringify(t)); ouvintes.forEach(f => f()); };
  window.addEventListener("storage", e => { if (e.key === CHAVE) ouvintes.forEach(f => f()); });
  const ouvirLocal = f => { ouvintes.add(f); f(); return () => ouvintes.delete(f); };

  function novoId(numero) {
    const a = new Uint8Array(6); crypto.getRandomValues(a);
    return numero + "-" + [...a].map(b => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
  }

  const Pedidos = {
    ETAPAS, FINAIS, PODE_CANCELAR,
    modoTeste: !usarFirebase,

    nomeStatus(s) { return (ETAPAS.find(e => e.id === s) || FINAIS[s] || { nome: s }).nome; },
    descStatus(s) { return (ETAPAS.find(e => e.id === s) || FINAIS[s] || { desc: "" }).desc; },

    /* Cliente: cria o pedido e devolve o id */
    async criar(dados) {
      const agora = Date.now();
      const id = novoId(dados.numero);
      const pedido = { ...dados, status: "recebido", criadoEm: agora, historico: [{ status: "recebido", em: agora }] };
      if (!usarFirebase) { const t = lerTodos(); t[id] = pedido; gravarTodos(t); return id; }
      const { fs, db } = await firebase();
      await fs.setDoc(fs.doc(db, "pedidos", id), pedido);
      return id;
    },

    /* Cliente e painel: acompanha um pedido em tempo real */
    ouvir(id, aoMudar, aoErro) {
      if (!usarFirebase) return ouvirLocal(() => aoMudar(lerTodos()[id] || null));
      let parar = () => {}, cancelado = false;
      firebase().then(({ fs, db }) => {
        if (cancelado) return;
        parar = fs.onSnapshot(fs.doc(db, "pedidos", id), s => aoMudar(s.exists() ? s.data() : null), e => aoErro && aoErro(e));
      }).catch(e => aoErro && aoErro(e));
      return () => { cancelado = true; parar(); };
    },

    /* Cliente: cancela (só enquanto não entrou em preparo) */
    async cancelar(id, motivo) {
      const em = Date.now();
      if (!usarFirebase) {
        const t = lerTodos(); const p = t[id];
        if (!p || !PODE_CANCELAR.includes(p.status)) throw new Error("Este pedido não pode mais ser cancelado.");
        p.status = "cancelado"; p.motivoCancelamento = motivo || ""; p.historico.push({ status: "cancelado", em });
        gravarTodos(t); return;
      }
      const { fs, db } = await firebase();
      await fs.updateDoc(fs.doc(db, "pedidos", id), {
        status: "cancelado", motivoCancelamento: motivo || "", historico: fs.arrayUnion({ status: "cancelado", em })
      });
    },

    /* ---------- Painel do dono ---------- */
    async entrar(email, senha) {
      if (!usarFirebase) return;
      const { auth, au } = await firebase();
      await auth.signInWithEmailAndPassword(au, email, senha);
    },
    async sair() { if (usarFirebase) { const { auth, au } = await firebase(); await auth.signOut(au); } },
    async aoMudarLogin(f) {
      if (!usarFirebase) { f({ email: "modo de teste" }); return; }
      const { auth, au } = await firebase();
      auth.onAuthStateChanged(au, f);
    },
    ouvirTodos(aoMudar, aoErro) {
      const ordenar = t => Object.entries(t).map(([id, p]) => ({ id, ...p })).sort((a, b) => b.criadoEm - a.criadoEm);
      if (!usarFirebase) return ouvirLocal(() => aoMudar(ordenar(lerTodos())));
      let parar = () => {};
      firebase().then(({ fs, db }) => {
        const q = fs.query(fs.collection(db, "pedidos"), fs.orderBy("criadoEm", "desc"), fs.limit(200));
        parar = fs.onSnapshot(q, s => aoMudar(s.docs.map(d => ({ id: d.id, ...d.data() }))), e => aoErro && aoErro(e));
      });
      return () => parar();
    },
    async mudarStatus(id, status) {
      const em = Date.now();
      if (!usarFirebase) { const t = lerTodos(); t[id].status = status; t[id].historico.push({ status, em }); gravarTodos(t); return; }
      const { fs, db } = await firebase();
      await fs.updateDoc(fs.doc(db, "pedidos", id), { status, historico: fs.arrayUnion({ status, em }) });
    },
    async apagarTestes() { if (!usarFirebase) gravarTodos({}); }
  };

  window.Pedidos = Pedidos;
})();

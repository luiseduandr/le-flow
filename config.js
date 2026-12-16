/* Le' Flow — configuração do Web Push.
   Servidor publicado em 2026-12-16 (Worker le-flow-push, cron 5 min).
   A chave PÚBLICA pode ficar no site; a privada nunca sai do Worker. */
window.LEFLOW_CONFIG = {
  /* Ex.: "https://le-flow-push.SEU-USUARIO.workers.dev" (sem barra no fim) */
  PUSH_API_URL: "https://le-flow-push.luiseduandr.workers.dev",
  /* Chave pública VAPID em base64url (gerada no deploy, ver DEPLOY.md) */
  VAPID_PUBLIC_KEY: "BJ-1BF__YXdh0QCqo_Xg_aE1H9u0fAy87Ts3epj2hvqSKzro5goyH5CTlSl6ycnZNPMCWQfLjbBIzxhpaeJYtvY"
};

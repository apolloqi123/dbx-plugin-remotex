// AI 助手空对话欢迎页的补充文案（标题、副标题 + 三条建议）。与 aiPanel 表同构：
// 七语 key 集一致，由 i18n 覆盖测试守卫。
const aiPanelEmptyMessages: Record<string, Record<string, string>> = {
  "en": {
    "aiPanel.emptyTitle": "What can I help you with?",
    "aiPanel.emptyBody": "Ask anytime, debug errors, or analyze your terminal context directly",
    "aiPanel.suggestion.disk": "Check the current host's CPU, memory and key service status",
    "aiPanel.suggestion.services": "Investigate recent terminal errors and suggest fix commands",
    "aiPanel.suggestion.ports": "Write a safe troubleshooting command for me",
  },
  "es": {
    "aiPanel.emptyTitle": "¿En qué puedo ayudarte?",
    "aiPanel.emptyBody": "Pregunta cuando quieras, depura errores o analiza directamente el contexto de la terminal",
    "aiPanel.suggestion.disk": "Revisa el uso de CPU, memoria y el estado de los servicios clave del host actual",
    "aiPanel.suggestion.services": "Investiga los errores recientes de la terminal y sugiere comandos de reparación",
    "aiPanel.suggestion.ports": "Escríbeme un comando de diagnóstico seguro para operaciones",
  },
  "it": {
    "aiPanel.emptyTitle": "Come posso aiutarti?",
    "aiPanel.emptyBody": "Chiedi quando vuoi, analizza errori o usa direttamente il contesto del terminale",
    "aiPanel.suggestion.disk": "Controlla CPU, memoria e stato dei servizi principali dell'host corrente",
    "aiPanel.suggestion.services": "Analizza gli errori recenti del terminale e suggerisci comandi di ripristino",
    "aiPanel.suggestion.ports": "Scrivi un comando di diagnostica sicuro per l'operatività",
  },
  "ja": {
    "aiPanel.emptyTitle": "どのようなお手伝いをしましょうか？",
    "aiPanel.emptyBody": "質問、エラーの調査、ターミナルのコンテキストを引用した分析ができます",
    "aiPanel.suggestion.disk": "現在のホストの CPU・メモリと主要サービスの状態を確認する",
    "aiPanel.suggestion.services": "最近のターミナルのエラーを調査し、修正コマンドを提案する",
    "aiPanel.suggestion.ports": "安全な運用調査コマンドを作成する",
  },
  "pt-BR": {
    "aiPanel.emptyTitle": "Como posso ajudar?",
    "aiPanel.emptyBody": "Pergunte quando quiser, investigue erros ou analise diretamente o contexto do terminal",
    "aiPanel.suggestion.disk": "Verifique o uso de CPU, memória e o status dos principais serviços do host atual",
    "aiPanel.suggestion.services": "Investigue os erros recentes do terminal e sugira comandos de correção",
    "aiPanel.suggestion.ports": "Escreva um comando de diagnóstico seguro para operações",
  },
  "zh-CN": {
    "aiPanel.emptyTitle": "有什么可以帮你处理？",
    "aiPanel.emptyBody": "可随时提问、排查报错，或引用终端上下文直接分析",
    "aiPanel.suggestion.disk": "检查当前主机的 CPU、内存与关键服务状态",
    "aiPanel.suggestion.services": "排查最近的终端报错并给出修复命令",
    "aiPanel.suggestion.ports": "帮我编写一条安全的运维排查命令",
  },
  "zh-TW": {
    "aiPanel.emptyTitle": "有什麼可以幫你處理？",
    "aiPanel.emptyBody": "可隨時提問、排查錯誤，或引用終端機內容直接分析",
    "aiPanel.suggestion.disk": "檢查目前主機的 CPU、記憶體與關鍵服務狀態",
    "aiPanel.suggestion.services": "排查最近的終端機錯誤並給出修復指令",
    "aiPanel.suggestion.ports": "幫我撰寫一條安全的維運排查指令",
  },
};

export default aiPanelEmptyMessages;

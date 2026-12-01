# Revezo

**Sua rotina, no seu ritmo.** Para dias que nunca se repetem do mesmo jeito: plantões, folgas e tudo o que cabe entre eles.

App Web gratuito (PWA), publicado no GitHub Pages e sincronizado pelo Firebase no plano gratuito Spark.

👉 [Abrir o Revezo](https://aline-cout.github.io/rotina/ROTINA%20-%20V%20FINAL/ROTINA.html)

## O que ele faz

- **Cadastro em 3 passos:** nome, e-mail e senha; como são os seus dias (parecidos, em escala ou ainda não sei); tipo de escala (24x72, 24x48, 12x36 ou personalizada) e o próximo plantão, com a prévia do ciclo.
- **Hoje:** saudação, cartão do dia (Plantão em azul-noite, Folga em areia, Dia comum), posição no ciclo, próximos dias e o quadro **A fazer → Em foco → Feito**. Arraste os cartões (mouse ou toque longo) ou toque em um cartão para movê-lo, adiar para amanhã, editar ou excluir.
- **Lembretes, como numa agenda:** toda atividade com horário pode ter lembrete (na hora, 5, 10, 15, 30 min, 1 h ou 2 h antes). O aviso aparece como notificação do sistema com o app aberto ou minimizado (ative em Ajustes › Lembretes). Para ser avisado **com o app fechado**, use **Adicionar à agenda do celular** no cartão da atividade ou no dia do calendário: o app gera um evento `.ics` com alarme para o Google Agenda, Calendário do iPhone etc. Tudo grátis, sem servidor de push.
- **Rotinas:** modelos de tarefas para Plantão, Folga e Dia comum, com sugestões e "Desfazer".
- **Calendário:** mês com plantões, hoje, férias e ajustes manuais. Toque em qualquer dia para **incluir uma atividade só naquela data** (sem mudar a rotina), editar ou excluir. Dias com atividade avulsa ganham um ponto dourado.
- **Ajustes:** nome, modo, escala, primeiro plantão, pausas e férias, backup e restauração, privacidade, sair e excluir a conta.
- **Funciona offline:** tudo fica salvo no aparelho e sincroniza quando a conexão volta. Pode ser instalado na tela inicial.

## Segurança e privacidade

| Camada | O que foi feito |
| --- | --- |
| Página | Content-Security-Policy estrita (sem scripts inline, só `self` e o SDK do Firebase), `object-src 'none'`, `base-uri 'none'`. |
| Dependências | SDK do Firebase fixado na versão 12.19.0 com **Subresource Integrity** (SHA-384): um CDN adulterado não roda no app. |
| XSS | Nenhum handler inline. Todo texto do usuário é escapado antes de virar HTML. |
| Dados | Tudo o que vem da nuvem, do backup ou do armazenamento local passa por `sanitizeData` (campos conhecidos, tipos, tamanhos, IDs seguros). |
| Banco | `firestore.rules`: cada conta acessa só o próprio documento, exige e-mail confirmado e recusa campos desconhecidos. |
| Conta | Senha de 8+ caracteres com letras e números, confirmação de e-mail, mensagens que não revelam se um e-mail tem conta, reautenticação para excluir. |
| Sincronização | Comparação de 3 vias: nunca sobrescreve em silêncio quando aparelho e nuvem mudaram separadamente. |
| Aparelho compartilhado | Ao sair com tudo sincronizado, a cópia local é apagada. |
| Cota gratuita | Histórico com mais de ~13 meses é podado; limites por lista evitam documentos grandes. |

### ⚠️ Passos no Console do Firebase (só a dona do projeto pode fazer)

1. **Publicar as regras novas:** Firestore Database › Regras › cole o conteúdo de [`firestore.rules`](firestore.rules) › Publicar.
2. **Restringir a chave da API:** Google Cloud Console › APIs e serviços › Credenciais › a chave do app Web › *Restrições de aplicativo: referenciadores HTTP* → `https://aline-cout.github.io/*` (e `http://localhost/*` para testes). Em *Restrições de API*, deixe só Identity Toolkit, Token Service e Cloud Firestore.
3. **Authentication › Configurações:** ative a *proteção contra enumeração de e-mail* e defina a *política de senha* (mínimo 8, exigir letra e número).
4. **Authentication › Modelos:** troque o nome do app nos e-mails para "Revezo" e o idioma para português.
5. Mantenha o projeto no **plano Spark** (sem faturamento).

### Antes do lançamento

- Preencha o e-mail de contato em `app.js` (`CONTACT_EMAIL`) e em `PRIVACIDADE.html` (`[SEU E-MAIL DE CONTATO]`).
- A cada nova versão, troque `revezo-1.0.4` em `ROTINA.html` e `sw.js` para os aparelhos receberem a atualização.

## Arquivos

- `ROTINA.html` — todas as telas (boas-vindas, cadastro, Hoje, Rotinas, Calendário, Ajustes, Excluir conta, Privacidade e ajuda).
- `core.js` — lógica pura e testável: escala, tarefas, sanitização, migração e sincronização.
- `app.js` — interface, conta, sincronização e arrastar cartões.
- `styles.css` — identidade Revezo (Tinta, Noite, Marfim, Areia, Latão; Instrument Serif + Geist), responsiva.
- `sw.js` + `manifest.webmanifest` + `icons/` — funcionamento offline e instalação.
- `firebase-config.js` — configuração pública do app Web (não é segredo; a proteção está nas regras).
- `firestore.rules` — regras de acesso.
- `PRIVACIDADE.html` — aviso de privacidade (LGPD).
- `tests/core.test.js` — testes automatizados.

## Desenvolvimento

```bash
node --test tests/          # testes da lógica (Node 18+)
python -m http.server 8000  # e abra http://localhost:8000/ROTINA.html
```

Para testar sem Firebase, deixe `firebase-config.js` como `window.ROUTINA_FIREBASE_CONFIG = {};` — o app entra em **modo local** (dados só no aparelho).

Quem usava a versão anterior ("Minha Rotina") tem os dados migrados automaticamente: escala, modelos, férias e histórico são preservados.

# Segurança

## Reportar vulnerabilidade

Não publique tokens, dados pessoais, provas de conceito exploráveis ou detalhes
de clientes em issues. Envie um advisory privado pelo GitHub Security Advisories
do repositório oficial. Inclua versão, impacto, reprodução mínima e mitigação.

## Cadeia de distribuição

- use somente tags SemVer e commits do repositório oficial;
- verifique a assinatura SSH da tag contra `release/allowed_signers`;
- confira checksums do GitHub Release;
- mantenha lockfile e ações do workflow pinadas;
- guarde secrets exclusivamente na Cloudflare;
- não registre recovery files, `.dev.vars` ou configs geradas;
- revise a branch `sync/vX.Y.Z` antes de fazer merge;
- capture bookmark D1 antes de migration.

O provisionador OAuth mantém tokens cifrados apenas durante a sessão curta,
revoga a autorização ao concluir/desconectar e remove sessões abandonadas. Os
detalhes estão em [OAUTH_PRIVACY.md](OAUTH_PRIVACY.md).

Versões sem suporte de segurança explícito são fornecidas “como estão”. Uma
correção publicada não é aplicada automaticamente a forks ou instalações rápidas.

Verificação local de uma release:

```bash
npm run release:verify-tag -- v1.2.3
npm run release:verify-assets -- v1.2.3 --directory=./release-baixada
```

A chave privada de assinatura não faz parte do repositório, dos pacotes ou da
Cloudflare. O Git contém somente a chave pública e a identidade permitida.

## Rotação da chave de releases em 2026-08-14

A partir de `v1.0.0-rc.43`, as releases são assinadas pela chave pública
`smartzap-release-signing-2026`, fingerprint
`SHA256:eXAnmq6xMaAnXxs975xvUZY2ISj6BFJDyzGm4rp5/vc`. A chave anterior permanece
em `release/allowed_signers` apenas para verificar o histórico até a RC42.

Como a chave privada anterior ficou indisponível, não existe assinatura cruzada.
Instalações novas já confiam na chave de 2026. Forks criados antes da RC43 devem
revisar esta alteração e atualizar uma única vez `release/allowed_signers` antes
de aceitar tags novas. Nunca aceite uma chave obtida apenas do pacote que está
sendo atualizado; confira o fingerprint neste documento e no repositório oficial.

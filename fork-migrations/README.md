# Migrações posteriores à baseline

Instalações novas recebem somente `provisioner/baseline/0001_fresh_install.sql`.
Migrações adicionadas depois da versão pública inicial ficam nesta pasta, são
append-only e precisam ser declaradas em `release/migrations.json`.

Nunca mova as 51 migrações históricas para cá: elas já foram consolidadas na
baseline final. Nunca altere uma migration depois de publicada.

`0002_release_history.sql` é a primeira prova pós-baseline. Ela cria somente
estrutura nova, continua compatível com o código do schema 1 e registra a
identidade de cada instalação ou atualização. O bootstrap valida o SHA-256 do
manifesto antes de consultar ou alterar qualquer recurso remoto.

`0003_repair_legacy_status_marker.sql` remove exclusivamente o marcador interno
`0035` que runtimes anteriores à rc.18 podiam recriar durante um rollback. Em
uma instalação pública ele nunca representa uma migration real, porque a
baseline final já contém todas as colunas correspondentes. A migration não
altera schema nem dados de negócio.

`0004_whatsapp_multichannel_foundation.sql` cria as entidades expansivas de
WABAs e canais e converte, de forma idempotente, o par global existente em um
canal padrão. Os campos legados são preservados durante a transição, portanto o
runtime anterior continua compatível em rollback.

`0005_channel_references.sql` adiciona referências anuláveis de canal às
entidades operacionais e referência de conta aos templates. Dados existentes
são associados pelo Phone Number ID quando disponível e, nos registros sem
essa informação, ao canal padrão. A migration não remove nem reescreve campos
legados.

`0006_templates_by_account.sql` troca a identidade global de template por
`conta + nome + idioma`. Os registros existentes preservam a conta associada
pela migration anterior; instalações sem canal usam temporariamente o escopo
legado vazio. Como a tabela é reconstruída e o runtime anterior não conhece a
nova chave, atualização exige checkpoint D1 e publicação coordenada do Worker.

`0007_conversations_by_channel.sql` mantém o contato canônico compartilhado,
mas troca a identidade da conversa para `contato + canal`. IDs e registros
filhos são preservados, e um mesmo contato passa a poder ter históricos
separados em números distintos. A reconstrução exige checkpoint D1 e publicação
coordenada do Worker; rollback restaura o bookmark e o Worker anterior.

`0018_invalidate_ai_after_codex_hub_transport_change.sql` invalida somente o
estado ativo de homologação dos modelos GPT-5.6 depois que o Codex Hub deixa de
usar fallback invisível para BYOK. O histórico permanece preservado e o runtime
anterior continua compatível, mas a IA fica fechada até uma nova matriz aprovar
os fingerprints da release atual.

`0019_whatsapp_account_token_expiration.sql` adiciona a validade opcional da
credencial por WABA. A coluna anulável preserva tokens antigos sem data conhecida
e permite que o runtime novo avise e bloqueie autorizações comprovadamente
expiradas, sem remover conta, canal ou histórico.

# Painel de viagem · Goioerê (PR) → Porto Alegre (RS)

Dashboard estático para planejar e acompanhar a viagem de ~910 km entre Goioerê e Porto Alegre.

**Ao vivo:** https://viagem.dfcarvalho.com

## O que tem

- **Rota completa** (OSRM, aproximando o trajeto padrão do Google Maps) em mapa interativo Leaflet, colorido por chuva, probabilidade de chuva ou qualidade da via, com radar (RainViewer).
- **17 trechos com nota de qualidade (1–5)**, administração, tipo de pista, pedágios e pontos de atenção.
- **Previsão hora a hora** (Open-Meteo) cruzada com a posição estimada em cada hora: onde você estará quando pegar chuva, trovoada, neblina ou noite.
- **Linha do tempo, faixa de km, mapa de calor, perfil de altitude e pedágios** (≈ R$ 79,70).
- **Opções:** data e hora de saída, ritmo, modelo meteorológico, paradas (com sugestões) e desvios por cidades intermediárias.
- **Modo ao vivo:** usa o GPS e o horário de quem acessa e recalcula tudo a partir do km atual. Mostra tempo agora, próximas horas, próximo alerta e pôr do sol.
- **Mobile-first:** barra fixa ao vivo, ajustes recolhíveis, tabela em cartões, instalável na tela inicial (PWA).

## Faça o seu: prompt para replicar

Este painel foi feito com o [Claude Code](https://claude.com/claude-code) a partir de um pedido em linguagem natural. Para criar um parecido para a sua viagem, troque o que está entre colchetes e cole o texto abaixo num agente de código:

```text
Crie um painel web completíssimo para uma viagem de carro de [CIDADE DE ORIGEM] até [CIDADE DE DESTINO], saindo em [DATA] por volta das [HORA]. É uma estrada que eu não conheço.

1. Rota: use o trajeto padrão (como o do Google Maps; o OSRM serve) e mostre em um mapa interativo com visão geral de toda a rota.
2. Trechos: divida a rota em trechos (rodovia, cidades, km inicial e final) e dê uma nota de qualidade de 1 a 5 para cada um, com tipo de pista, quem administra, pedágios com valores atuais e pontos de atenção. Pesquise fontes reais (CNT, DNIT, concessionárias, imprensa regional) e indique o grau de confiança.
3. Clima hora a hora: pegue a previsão do dia da viagem (Open-Meteo) e estime onde eu estarei em cada hora, para eu saber onde vou pegar chuva, trovoada, neblina, vento forte e noite. Mostre isso no mapa, em uma linha do tempo e em uma tabela.
4. Informações de apoio: perfil de altitude, pedágios com total, pôr do sol, checklist antes de sair, telefones úteis e links para Google Maps e Waze.
5. Opções: alterar data e hora de saída, ritmo de condução, adicionar paradas (com sugestões) e desvios por outras cidades.
6. Tempo real: ao abrir o site, use a localização e o horário de quem acessa e recalcule tudo a partir de onde a pessoa está, com o tempo agora e nas próximas horas.
7. Celular: layout adaptado para smartphone e instalável na tela inicial; tema claro e escuro; gráficos acessíveis com tooltips.

Trabalhe em ciclos: construa, teste no navegador (desktop e celular), corrija e refine até ficar muito bom. No final, publique em [SEU DOMÍNIO].
```

## Estrutura

```
public/            site estático publicado
  index.html
  app.js           toda a lógica (vanilla JS, sem build)
  styles.css
  data.js          dados embutidos (gerado por data/build_data.py)
data/
  build_data.py    gera public/data.js a partir dos JSON brutos
  *.json           rota OSRM, cidades (Nominatim), altitude, snapshot da previsão
wrangler.jsonc     Cloudflare Workers (static assets) + domínio customizado
deploy.sh          publica (use --rebuild para regenerar data.js antes)
```

## Rodar localmente

```bash
cd public && python -m http.server 8765
# abra http://localhost:8765
```

## Publicar

```bash
./deploy.sh            # npx wrangler deploy
./deploy.sh --rebuild  # regenera data.js e publica
```

## Fontes

OSRM · Open-Meteo (previsão, condições atuais, altitude) · Nominatim/OpenStreetMap · RainViewer · Esri / OSM (mapas). Qualidade das vias: CNT, DNIT, FIESC, concessionárias e imprensa regional. As posições de pedágio são aproximadas.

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

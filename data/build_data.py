# Gera public/data.js a partir dos dados brutos (OSRM, Nominatim, Open-Meteo) + curadoria de trechos.
import json, bisect, math, datetime, os

HERE = os.path.dirname(os.path.abspath(__file__))
P = lambda f: os.path.join(HERE, f)

R = json.load(open(P('route_cum.json')))
coords, cd, ct = R['coords'], R['cd'], R['ct']
places = json.load(open(P('places.json'), encoding='utf-8'))
elev = json.load(open(P('elev.json')))
wx = json.load(open(P('wx_snapshot.json')))
route_raw = json.load(open(P('route.json')))['routes'][0]

# ---------- simplificação Douglas-Peucker (mantendo km/tempo acumulados) ----------
def dp(idx, eps):
    keep = [False] * len(idx)
    keep[0] = keep[-1] = True
    stack = [(0, len(idx) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = coords[idx[a]]; bx, by = coords[idx[b]]
        dx, dy = bx - ax, by - ay
        L = dx * dx + dy * dy
        best, bi = -1, -1
        for i in range(a + 1, b):
            px, py = coords[idx[i]]
            if L == 0:
                d = math.hypot(px - ax, py - ay)
            else:
                t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L))
                d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
            if d > best:
                best, bi = d, i
        if best > eps:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [idx[i] for i in range(len(idx)) if keep[i]]

kept = dp(list(range(len(coords))), 0.00025)
pts = [[round(coords[i][1], 5), round(coords[i][0], 5), round(cd[i] / 1000, 3), round(ct[i])] for i in kept]

# ---------- passos (para o painel "manobras" e para rotas recalculadas) ----------
steps = []
cum = 0
for s in route_raw['legs'][0]['steps']:
    steps.append({'km': round(cum / 1000, 2), 'ref': s.get('ref') or '', 'name': s.get('name') or ''})
    cum += s['distance']

# ---------- previsão (snapshot) ----------
fields = {'temperature_2m': 't', 'apparent_temperature': 'at', 'precipitation': 'mm',
          'precipitation_probability': 'pp', 'weather_code': 'code', 'wind_speed_10m': 'ws',
          'wind_gusts_10m': 'g', 'visibility': 'vis', 'cloud_cover': 'cc', 'cape': 'cape',
          'relative_humidity_2m': 'rh'}
wx_out = {'model': 'best_match', 'start': '2026-12-20', 'times': wx[0]['hourly']['time'], 'pts': [],
          'sun': [{'d': d, 'rise': r[-5:], 'set': s[-5:]} for d, r, s in zip(wx[0]['daily']['time'], wx[0]['daily']['sunrise'], wx[0]['daily']['sunset'])],
          'sunEnd': [{'d': d, 'rise': r[-5:], 'set': s[-5:]} for d, r, s in zip(wx[-1]['daily']['time'], wx[-1]['daily']['sunrise'], wx[-1]['daily']['sunset'])],
          'fetchedAt': datetime.datetime.now().strftime('%Y-%m-%d %H:%M')}
for w in wx:
    h = w['hourly']
    wx_out['pts'].append({v: [None if x is None else (round(x) if v in ('vis', 'cape', 'cc', 'rh', 'pp', 'code') else round(x, 1)) for x in h[k]] for k, v in fields.items()})

# ---------- curadoria dos trechos ----------
# nota 1..5 (1 péssimo, 2 ruim, 3 regular, 4 bom, 5 ótimo); conf = confiança da avaliação
SEG = [
 dict(id='s1', a=0, b=53.0, road='PR-180', title='Goioerê → Quarto Centenário → Nova Aurora', uf='PR', q=3, conf='baixa',
      admin='DER-PR (estadual, sem concessão)', pista='Simples, sem duplicação', toll=None,
      desc='Rodovia estadual rural de pista simples. Primeiro trecho da viagem, com relevo suave do noroeste paranaense.',
      watch=['Veículos agrícolas e caminhões de grãos em velocidade baixa: ultrapasse só com visibilidade total.',
             'Acostamento irregular ou inexistente em partes do trecho.',
             'Previsão de garoa/chuva logo na saída: pista pode estar escorregadia.']),
 dict(id='s2', a=53.0, b=62.5, road='PR-239', title='Ligação por Nova Aurora', uf='PR', q=3, conf='baixa',
      admin='DER-PR', pista='Simples', toll=None,
      desc='Curta ligação estadual até a BR-369, com passagem próxima à área urbana de Nova Aurora.',
      watch=['Travessia urbana: lombadas, radares e pedestres.']),
 dict(id='s3', a=62.5, b=113.8, road='BR-369', title='Nova Aurora → Corbélia → Cascavel', uf='PR', q=4, conf='média',
      admin='Concessão Via Campo (Lote 5 do Paraná, desde 2026)', pista='Simples com terceiras faixas; duplicação prevista em contrato',
      toll='Praça de Corbélia: R$ 18,80 (carro; valor de maio/2026, cabine física)',
      desc='Rodovia federal concedida, com manutenção da concessionária. Tráfego intenso de caminhões entre Corbélia e Cascavel, trecho que ainda precisa de duplicação.',
      watch=['Fila de caminhões: use as terceiras faixas para ultrapassar.',
             'Chegada a Cascavel com temporais previstos (≈11h30 em 20/12): reduza a velocidade e acenda os faróis.']),
 dict(id='s4', a=113.8, b=131.7, road='BR-277', title='Contorno de Cascavel', uf='PR', q=4, conf='média',
      admin='Concessão EPR Iguaçu (Lote 6)', pista='Duplicada', toll=None,
      desc='Pista dupla em volta de Cascavel. A praça de Cascavel da BR-277 fica a leste da cidade, fora deste percurso.',
      watch=['Muitos acessos, retornos e trânsito urbano.',
             'Fique à direita para seguir pela BR-163 sentido Lindoeste/Capitão Leônidas Marques.']),
 dict(id='s5', a=131.7, b=206.0, road='BR-163', title='Cascavel → Lindoeste → Santa Lúcia → Capitão Leônidas Marques', uf='PR', q=3, conf='média',
      admin='Concessão EPR Iguaçu (Lote 6)', pista='Simples; duplicação antiga parcialmente executada e parada',
      toll='Pórtico free flow em Lindoeste: R$ 19,10 (carro, valor de nov/2026). Sem cabine: pague pela placa no app ou site da EPR Iguaçu, ou use a tag',
      desc='Trecho com obras de duplicação inacabadas há anos (há trechos duplicados que ainda não foram liberados) e protestos contra o pedágio. Desce do planalto de Cascavel (~720 m) até o vale do Rio Iguaçu (~270 m), com curvas e ponte em Capitão Leônidas Marques.',
      watch=['Desvios e estreitamentos junto às obras de duplicação paradas.',
             'Descida para o Rio Iguaçu: use freio-motor e cuidado com caminhões lentos na subida.',
             'Pedágio sem cancela: não esqueça de pagar o free flow para evitar multa.']),
 dict(id='s6', a=206.0, b=275.0, road='PR-182', title='Realeza → Ampére', uf='PR', q=3, conf='baixa',
      admin='Concessão EPR Iguaçu (Lote 6)', pista='Simples; duplicações e viaduto em Realeza previstos no contrato',
      toll='Pórtico free flow em Ampére: ≈ R$ 14 (R$ 13,40 em fev/2026 + reajuste de 5,76% em nov/2026, valor estimado)',
      desc='Rodovia estadual concedida no sudoeste do Paraná, com relevo ondulado e travessias urbanas. A concessão ainda está no começo, e as obras de melhoria seguem previstas.',
      watch=['Relevo ondulado com ultrapassagens limitadas.', 'Pedágio sem cancela em Ampére.']),
 dict(id='s7', a=275.0, b=301.3, road='PR-483', title='Ampére → Francisco Beltrão', uf='PR', q=3, conf='baixa',
      admin='Concessão EPR Iguaçu (Lote 6)', pista='Simples', toll=None,
      desc='Chegada a Francisco Beltrão, polo do sudoeste e bom ponto para almoço e combustível.',
      watch=['Trânsito urbano em Francisco Beltrão.', 'Temporais previstos na região entre 14h e 15h de 20/12.']),
 dict(id='s8', a=301.3, b=340.9, road='PR-180', title='Francisco Beltrão → Marmeleiro → Renascença → divisa PR/SC', uf='PR', q=3, conf='baixa',
      admin='DER-PR', pista='Simples', toll=None,
      desc='Estrada estadual em relevo acidentado até a divisa com Santa Catarina. Sobe até ~940 m perto de Campo Erê, o ponto mais alto da viagem.',
      watch=['Curvas e aclives fortes, com risco de neblina e temporais na serra.', 'Sinal de celular pode falhar entre as cidades.']),
 dict(id='s9', a=340.9, b=378.5, road='SC-160', title='Campo Erê → Saltinho', uf='SC', q=2, conf='média',
      admin='SIE/SC (estadual)', pista='Simples', toll=None,
      desc='Trecho estadual catarinense com pedidos formais de operação tapa-buracos entre Campo Erê e Saltinho (2025). Pista simples, sem acostamento em partes.',
      watch=['Buracos e remendos: mantenha distância do veículo da frente para ver a pista.',
             'Ponto mais alto da rota (~940 m): mais sujeito a neblina e a rajadas.']),
 dict(id='s10', a=378.5, b=401.1, road='BR-158 / estradas municipais', title='Bom Jesus do Oeste → Maravilha', uf='SC', q=3, conf='baixa',
      admin='DNIT e municípios', pista='Simples; ~13 km por estradas municipais (Linha Zimmermann, Linha Chinelo Queimado)',
      toll=None,
      desc='O cálculo de rota corta por cerca de 13 km de estradas municipais rurais (Linha Zimmermann/Iraja/Chinelo Queimado) entre a BR-158 e Maravilha. O Google Maps pode indicar o mesmo atalho ou seguir só por rodovias. Confira no Google Maps antes de sair.',
      watch=['Se o GPS mandar para estrada de chão com chuva, prefira seguir pelas rodovias (SC-160/SC-492/BR-282) até Maravilha: são poucos minutos a mais.',
             'Estradas rurais estreitas, sem acostamento e com animais na pista.']),
 dict(id='s11', a=401.1, b=451.2, road='BR-158', title='Maravilha → Cunha Porã → Caibi → Palmitos → Iraí (ponte do Rio Uruguai)', uf='SC', q=2, conf='média',
      admin='DNIT (federal, sem concessão)', pista='Simples',
      toll=None,
      desc='Estudo da FIESC registrou buracos e deformações no pavimento entre Maravilha e Iraí, com restauração contratada mas com poucas frentes de obra. Desce até o vale do Rio Uruguai (~220 m), com curvas, e cruza a divisa SC/RS na ponte de Iraí.',
      watch=['Buracos e ondulações: reduza a velocidade, principalmente com a pista molhada.',
             'Descida sinuosa até o Rio Uruguai.', 'Pare-e-siga pontual em obras de conservação do DNIT.']),
 dict(id='s12', a=451.2, b=563.0, road='BR-386', title='Iraí → Frederico Westphalen → Seberi → Boa Vista das Missões → Sarandi', uf='RS', q=3, conf='média',
      admin='DNIT (sem concessão neste trecho)', pista='Simples; duplicação ainda em fase de edital ou projeto',
      toll=None,
      desc='Início da BR-386 no RS. Pista simples e movimentada, com travessias urbanas. O MPF recomendou correções urgentes de segurança e sinalização na travessia de Frederico Westphalen (km 31 a 38).',
      watch=['Travessia urbana de Frederico Westphalen, com sinalização deficiente apontada pelo MPF.',
             'Temporais previstos perto de São José das Missões e Sarandi por volta das 18h–19h de 20/12.']),
 dict(id='s13', a=563.0, b=625.0, road='BR-386', title='Sarandi → Almirante Tamandaré do Sul → Carazinho', uf='RS', q=3, conf='média',
      admin='DNIT (sem concessão)', pista='Simples; projeto de duplicação Carazinho–Sarandi entregue para set/2026, obra sem data',
      toll=None,
      desc='Trecho de 50 km sem concessão e com tráfego pesado. Relatos apontam pavimento bom nos perímetros urbanos e pior fora deles.',
      watch=['Pavimento irregular fora das cidades.', 'Por do sol ≈ 19h20: daqui em diante a viagem segue à noite.']),
 dict(id='s14', a=625.0, b=790.0, road='BR-386', title='Carazinho → Soledade → Fontoura Xavier → Pouso Novo → Lajeado', uf='RS', q=4, conf='média',
      admin='Concessão Motiva ViaSul (antiga CCR ViaSul)', pista='Simples com terceiras faixas e trechos duplicados',
      toll='Praças em Victor Graeff e Fontoura Xavier: R$ 6,90 cada (carro, desde ago/2026)',
      desc='Trecho concedido, com boa conservação, atendimento ao usuário (guincho e ambulância) e telefone 0800. Inclui a descida da serra entre Pouso Novo e Marques de Souza (de ~700 m até ~40 m), com curvas.',
      watch=['Descida da serra à noite: curvas fechadas e neblina provável (visibilidade < 500 m prevista em 20/12).',
             'Caminhões lentos nas subidas.']),
 dict(id='s15', a=790.0, b=876.0, road='BR-386', title='Lajeado → Estrela → Paverama → Tabaí → Montenegro', uf='RS', q=4, conf='média',
      admin='Concessão Motiva ViaSul', pista='Duplicada',
      toll='Praças em Paverama e Montenegro: R$ 6,90 cada (carro)',
      desc='Pista dupla no Vale do Taquari. Em dezembro/2026 há obras na cabeceira da ponte do Rio Taquari e no retorno da Havan (km 349), com bloqueios de faixa e pare-e-siga em horário diurno.',
      watch=['Obras na ponte do Taquari (Lajeado/Estrela): possível estreitamento para 1 faixa.',
             'Neblina densa prevista à noite entre Tabaí e Montenegro (visibilidade ≈ 200 m).']),
 dict(id='s16', a=876.0, b=891.3, road='BR-386', title='Nova Santa Rita → Canoas', uf='RS', q=4, conf='média',
      admin='Concessão Motiva ViaSul', pista='Duplicada', toll=None,
      desc='Chegada à Região Metropolitana de Porto Alegre, com mais acessos e trânsito.',
      watch=['Fluxo de retorno à capital em domingo à noite.']),
 dict(id='s17', a=891.3, b=round(cd[-1] / 1000, 1), road='BR-448', title='Rodovia do Parque → Porto Alegre', uf='RS', q=4, conf='média',
      admin='DNIT', pista='Duplicada (via expressa)', toll=None,
      desc='Via expressa sem pedágio que liga Canoas a Porto Alegre, chegando pela Av. Castello Branco.',
      watch=['Chegada noturna: atenção aos acessos e às saídas da Castello Branco.']),
]

TOLLS = [
 dict(km=86, name='Corbélia', road='BR-369', op='Via Campo', price=18.80, kind='Praça (cabine)', ref='maio/2026', approx=True),
 dict(km=162, name='Lindoeste', road='BR-163', op='EPR Iguaçu', price=19.10, kind='Free flow (sem cabine)', ref='nov/2026', approx=True),
 dict(km=243, name='Ampére', road='PR-182', op='EPR Iguaçu', price=14.20, kind='Free flow (sem cabine)', ref='estimado nov/2026', approx=True),
 dict(km=650, name='Victor Graeff', road='BR-386', op='Motiva ViaSul', price=6.90, kind='Praça (cabine)', ref='ago/2026', approx=True),
 dict(km=716, name='Fontoura Xavier', road='BR-386', op='Motiva ViaSul', price=6.90, kind='Praça (cabine)', ref='ago/2026', approx=True),
 dict(km=820, name='Paverama', road='BR-386', op='Motiva ViaSul', price=6.90, kind='Praça (cabine)', ref='ago/2026', approx=True),
 dict(km=866, name='Montenegro', road='BR-386', op='Motiva ViaSul', price=6.90, kind='Praça (cabine)', ref='ago/2026', approx=True),
]

out = {
  'generatedAt': datetime.datetime.now().strftime('%Y-%m-%d %H:%M'),
  'origin': {'name': 'Goioerê, PR', 'lat': -24.1850, 'lon': -53.0280},
  'dest': {'name': 'Porto Alegre, RS', 'lat': -30.0346, 'lon': -51.2177},
  'route': {'pts': pts, 'distKm': round(cd[-1] / 1000, 1), 'durS': round(ct[-1]), 'steps': steps},
  'places': [{'km': p['km'], 'lat': round(p['lat'], 4), 'lon': round(p['lon'], 4), 'city': p['city'], 'uf': p['uf']} for p in places],
  'elev': elev, 'segments': SEG, 'tolls': TOLLS, 'wx': wx_out,
}
os.makedirs(os.path.join(HERE, '..', 'public'), exist_ok=True)
js = 'window.TRIP_DATA=' + json.dumps(out, ensure_ascii=False, separators=(',', ':')) + ';\n'
open(os.path.join(HERE, '..', 'public', 'data.js'), 'w', encoding='utf-8').write(js)
print('pts', len(pts), 'bytes', len(js))

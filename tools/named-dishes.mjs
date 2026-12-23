// named-dishes.mjs — writes js/named-dishes.js, and records where its numbers come from.
//
//   node tools/named-dishes.mjs
//
// To add or correct a dish, edit it here and run that; don't edit the output.
//
// Three kinds of source, best first:
//   usda  — USDA FNDDS (survey foods), per 100 g × USDA's own serving weight.
//   chain — Thai Express's published nutrition sheet (Oct 2024): sauce + chicken + rice/noodles.
//           https://thaiexpress.ca/wp-content/uploads/2024/10/Nutrional_Info_Update_ENG.pdf
//   calc  — no published figures: a typical recipe worked out from USDA SR Legacy
//           ingredients. Calories and macros only. Sodium, fiber, saturated fat and
//           added sugar depend on the cook, so they stay UNKNOWN (left out, never 0).
//
// `noSodium`: USDA's recipe for that dish has almost no salt in it (under 200 mg per
// 100 g for a seasoned dish). A low number would read as "safe", so it's left out too.

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const r0 = Math.round;
const r1 = (n) => Math.round(n * 10) / 10;

// name, servingSize, servingUnit, grams, [kcal, protein, carbs, fat, fiber, sodium, satFat] per 100 g, FDC id, tags
const usda = (name, size, unit, g, v, fdc, tags, { noSodium = false } = {}) => ({
  name, size, unit, tags, src: `USDA FDC ${fdc}`,
  v: { calories: v[0], protein: v[1], carbs: v[2], fat: v[3], fiber: v[4], ...(noSodium ? {} : { sodium: v[5] }), saturatedFat: v[6] },
  k: g / 100,
});

// Thai Express rows: [g, kcal, protein, carbs, fat, fiber, sodium, satFat]
const TE = {
  basil: [170, 270, 4, 29, 14, 3, 1330, 1], padSeeEw: [155, 340, 1, 22, 28, 1, 2210, 2],
  green: [245, 340, 4, 22, 25, 2, 950, 14], red: [230, 340, 5, 21, 25, 2, 920, 10],
  tomYum: [795, 330, 15, 46, 12, 2, 2950, 1.5],
  chicken: [70, 80, 16, 0, 1, 0, 20, 0.3], shrimp: [36, 40, 7, 0, 0.5, 0, 55, 0.1],
  egg: [57, 83, 7, 1, 5.4, 0, 100, 0], rice: [200, 205, 4, 45, 0, 1, 0, 0], noodles: [200, 270, 5, 63, 0, 4, 10, 0],
};
const chain = (name, size, unit, parts, tags, perGrams = null) => {
  const s = parts.reduce((a, p) => a.map((x, i) => x + TE[p][i]), Array(8).fill(0));
  return {
    name, size, unit, tags, src: `Thai Express: ${parts.join(' + ')}`,
    v: { calories: s[1], protein: s[2], carbs: s[3], fat: s[4], fiber: s[5], sodium: s[6], saturatedFat: s[7] },
    k: perGrams ? perGrams / s[0] : 1,
  };
};

// USDA SR Legacy, per 100 g: [kcal, protein, carbs, fat]. FDC id in the comment.
const I = {
  groundChicken: [189, 23.3, 0, 10.9], // 171117
  chickenBreast: [165, 31, 0, 3.57], // 171477
  chickenThigh: [179, 24.8, 0, 8.15], // 172388
  drumstick: [169, 27.5, 0, 5.71], // 172377
  porkShoulder: [269, 23.1, 0, 18.9], // 168259
  spareribs: [397, 29.1, 0, 30.3], // 167854
  porkBelly: [518, 9.34, 0, 53], // 167812
  flankSteak: [202, 27.6, 0, 9.31], // 169435
  egg: [155, 12.6, 1.12, 10.6], // 173424
  tofu: [78, 9.04, 2.85, 4.17], // 172448
  chickpeas: [164, 8.86, 27.4, 2.59], // 173799
  rice: [130, 2.69, 28.2, 0.28], // 169757
  stickyRice: [97, 2.02, 21.1, 0.19], // 169711
  riceNoodles: [108, 1.79, 24, 0.2], // 168914
  glassNoodlesDry: [351, 0.16, 86.1, 0.06], // 174258
  riceFlour: [366, 5.95, 80.1, 1.42], // 169714
  bread: [272, 10.8, 51.9, 2.42], // 172675
  coconutMilk: [197, 2.02, 2.81, 21.3], // 170173
  oil: [884, 0, 0, 100], // 172336
  sesameOil: [884, 0, 0, 100], // 171016
  butter: [717, 0.85, 0.06, 81.1], // 173430
  mayo: [680, 0.96, 0.57, 74.8], // 171009
  peanuts: [587, 24.4, 21.3, 49.7], // 173806
  peanutButter: [598, 22.2, 22.3, 51.4], // 172470
  sugar: [387, 0, 100, 0], // 169655
  fishSauce: [35, 5.06, 3.64, 0.01], // 174531
  soySauce: [53, 8.14, 4.93, 0.57], // 174277
  oysterSauce: [51, 1.35, 10.9, 0.25], // 174529
  limeJuice: [25, 0.42, 8.42, 0.07], // 168156
  garlic: [149, 6.36, 33.1, 0.5], // 169230
  onion: [40, 1.1, 9.34, 0.1], // 170000
  tomato: [18, 0.88, 3.89, 0.2], // 170457
  tomatoSauce: [24, 1.2, 5.31, 0.3], // 170054
  redPepper: [26, 0.99, 6.03, 0.3], // 170108
  greenBeans: [31, 1.83, 6.97, 0.22], // 169961
  carrot: [41, 0.93, 9.58, 0.24], // 170393
  cabbage: [25, 1.28, 5.8, 0.1], // 169975
  spinach: [23, 2.86, 3.63, 0.39], // 168462
  mushroom: [22, 3.09, 3.26, 0.34], // 169251
  chineseBroccoli: [22, 1.14, 3.81, 0.72], // 169392
  papaya: [43, 0.47, 10.8, 0.26], // 169926 (ripe: USDA has no green papaya, so carbs run a little high)
  mango: [60, 0.82, 15, 0.38], // 169910
  daikon: [18, 0.6, 4.1, 0.1], // 168451
  cucumber: [15, 0.65, 3.63, 0.11], // 168409
  beanSprouts: [30, 3.04, 5.94, 0.18], // 169957
  lettuce: [15, 1.36, 2.87, 0.15], // 169249
  basil: [23, 3.15, 2.65, 0.64], // 172232
  kimchi: [15, 1.1, 2.4, 0.5], // 170392
  nori: [35, 5.81, 5.11, 0.28], // 168458
};
const calc = (name, size, unit, recipe, tags) => {
  const s = [0, 0, 0, 0];
  for (const [ing, g] of Object.entries(recipe)) I[ing].forEach((x, i) => { s[i] += (x * g) / 100; });
  return { name, size, unit, tags, src: 'calculated from USDA ingredients', k: 1, v: { calories: s[0], protein: s[1], carbs: s[2], fat: s[3] } };
};

export const SECTIONS = {
  Thai: [
    chain('Pad Krapow (Thai basil chicken with rice)', 1, 'plate (~440g)', ['basil', 'chicken', 'rice'],
      'pad krapow phad pat ka prow kaprow ka pow kapow krapao kra pao kraprow kra prow kaprao ka prao krapraw kaphrao ka phrao gaprao ga prao grapao gra pao krapow gai kai moo holy basil thai chicken basil stir fry asian ผัดกะเพรา ผัดกระเพรา ข้าวกะเพราไก่ กะเพรา กระเพรา'),
    chain('Pad Krapow, no rice (Thai basil chicken)', 1, 'serving (~240g)', ['basil', 'chicken'],
      'pad krapow phad pat ka prow kaprow ka pow kapow krapao kra pao kraprow kra prow kaprao ka prao krapraw kaphrao ka phrao gaprao ga prao grapao gra pao krapow gai kai moo holy basil thai chicken basil stir fry asian without rice ผัดกะเพรา ผัดกระเพรา กะเพรา กระเพรา'),
    chain('Pad See Ew (Thai soy sauce noodles with chicken)', 1, 'plate (~480g)', ['padSeeEw', 'chicken', 'egg', 'noodles'],
      'pad see ew phad pat see iew si ew siew si io sew wide rice noodles chicken egg thai asian ผัดซีอิ๊ว'),
    chain('Gaeng Keow Wan (Thai green curry with chicken)', 1, 'serving, no rice (~315g)', ['green', 'chicken'],
      'gaeng keow wan kaeng khiao khiaw green curry chicken coconut thai asian แกงเขียวหวาน'),
    chain('Gaeng Keow Wan with rice (Thai green curry with chicken)', 1, 'plate (~515g)', ['green', 'chicken', 'rice'],
      'gaeng keow wan kaeng khiao khiaw green curry chicken rice coconut thai asian แกงเขียวหวาน'),
    chain('Gaeng Daeng (Thai red curry with chicken)', 1, 'serving, no rice (~300g)', ['red', 'chicken'],
      'gaeng daeng kaeng phet ped red curry chicken coconut thai asian แกงเผ็ด แกงแดง'),
    chain('Tom Yum Goong (Thai hot and sour shrimp soup)', 1, 'cup (245g)', ['tomYum', 'shrimp'],
      'tom yum goong kung yam tomyum shrimp prawn soup spicy sour lemongrass thai asian ต้มยำกุ้ง ต้มยำ', 245),
    calc('Pad Kee Mao (Thai drunken noodles with chicken)', 1, 'plate (~400g)',
      { riceNoodles: 200, chickenBreast: 85, oil: 14, oysterSauce: 15, soySauce: 10, sugar: 5, redPepper: 40, chineseBroccoli: 40, basil: 5 },
      'pad kee mao phad pat ki mao khi kimao drunken noodles basil chicken thai asian ผัดขี้เมา'),
    calc('Tom Kha Gai (Thai coconut chicken soup)', 1, 'cup (245g)',
      { coconutMilk: 90, chickenBreast: 45, mushroom: 30, fishSauce: 5, limeJuice: 5, sugar: 3 },
      'tom kha gai kai ka tomkha coconut chicken soup galangal thai asian ต้มข่าไก่ ต้มข่า'),
    calc('Larb Gai (Thai minced chicken salad)', 1, 'cup (~180g)',
      { groundChicken: 125, riceFlour: 6, onion: 20, limeJuice: 15, fishSauce: 10, basil: 5, sugar: 1 },
      'larb gai kai laab lap laap lahb laarb minced ground chicken salad lime thai lao isan asian ลาบไก่ ลาบ'),
    calc('Som Tam (Thai green papaya salad)', 1, 'cup (~215g)',
      { papaya: 130, tomato: 30, greenBeans: 20, peanuts: 12, sugar: 8, fishSauce: 10, limeJuice: 15, garlic: 3 },
      'som tam tum somtam somtum green papaya salad peanuts lime thai lao isan asian ส้มตำ'),
    calc('Chicken Satay with Peanut Sauce', 4, 'skewers + 2 tbsp sauce',
      { chickenThigh: 113, coconutMilk: 30, oil: 3, sugar: 7, peanutButter: 16 },
      'chicken satay sate satey skewers skewer peanut sauce grilled thai indonesian malaysian asian สะเต๊ะ'),
    calc('Khao Niao Mamuang (Thai mango sticky rice)', 1, 'plate (~330g)',
      { stickyRice: 150, coconutMilk: 60, sugar: 18, mango: 100 },
      'khao niao niaow neow mamuang mango sticky rice coconut dessert sweet thai asian ข้าวเหนียวมะม่วง'),
  ],
  Vietnamese: [
    calc('Bánh Mì (Vietnamese pork sandwich)', 1, 'sandwich (~265g)',
      { bread: 100, porkShoulder: 75, mayo: 10, carrot: 25, daikon: 25, cucumber: 25, sugar: 3 },
      'banh mi bahn mi banhmi vietnamese pork sandwich baguette pickled carrot asian'),
    calc('Bún Thịt Nướng (Vietnamese grilled pork noodle bowl)', 1, 'bowl (~460g)',
      { riceNoodles: 200, porkShoulder: 90, lettuce: 40, beanSprouts: 30, cucumber: 40, carrot: 20, peanuts: 8, fishSauce: 15, sugar: 12, oil: 5 },
      'bun thit nuong bun cha vermicelli bowl grilled pork rice noodles vietnamese asian'),
  ],
  Korean: [
    usda('Kimchi', 0.5, 'cup (75g)', 75, [15, 1.1, 2.4, 0.5, 1.6, 498, 0.067], 2710077,
      'kimchi kimchee gimchi kim chee chi fermented spicy cabbage side banchan korean asian 김치'),
    usda('Tteokbokki (Korean spicy rice cakes)', 1, 'cup (250g)', 250, [131, 4.11, 19.61, 4.05, 0.8, 198, 0.939], 2708957,
      'tteokbokki dukboki ddukbokki topokki tteok bokki ddeokbokki spicy rice cakes gochujang korean asian 떡볶이', { noSodium: true }),
    calc('Bulgogi (Korean marinated beef)', 1, 'cup (~150g)',
      { flankSteak: 113, soySauce: 12, sugar: 8, sesameOil: 5, onion: 30 },
      'bulgogi bulgoki pulgogi marinated grilled beef korean bbq barbecue asian 불고기'),
    calc('Japchae (Korean glass noodles with beef)', 1, 'cup (~200g)',
      { glassNoodlesDry: 40, flankSteak: 25, spinach: 25, carrot: 20, onion: 20, mushroom: 15, soySauce: 10, sugar: 5, sesameOil: 5, oil: 4 },
      'japchae chapchae jap chae glass noodles sweet potato noodles beef vegetables korean asian 잡채'),
    calc('Kimchi Jjigae (Korean kimchi stew with pork)', 1, 'bowl (1½ cups)',
      { kimchi: 120, porkBelly: 40, tofu: 75, onion: 20, oil: 3 },
      'kimchi jjigae chigae jigae kimchee stew soup pork tofu korean asian 김치찌개'),
    calc('Kimbap (Korean seaweed rice roll)', 1, 'roll (~10 pieces)',
      { rice: 150, egg: 25, carrot: 20, spinach: 25, flankSteak: 25, nori: 3, sesameOil: 5, daikon: 20 },
      'kimbap gimbap kim bap seaweed rice roll beef egg korean asian 김밥'),
  ],
  Chinese: [
    usda('Congee with Meat (Chinese rice porridge)', 1, 'cup (255g)', 255, [58, 4.34, 7, 1.28, 0.1, 246, 0.449], 2708981,
      'congee jook juk zhou zuk rice porridge gruel lugaw arroz caldo chicken pork chinese asian 粥'),
    usda('Hot and Sour Soup', 1, 'cup (245g)', 245, [39, 2.58, 4.35, 1.21, 0.5, 376, 0.229], 2707136,
      'hot and sour soup suan la tang tofu egg spicy chinese takeout asian 酸辣汤 酸辣湯'),
    usda('Wonton Soup', 1, 'cup (245g)', 245, [33, 2.39, 2.95, 1.31, 0.3, 370, 0.406], 2709160,
      'wonton soup won ton wontons wonton dumpling broth chinese takeout asian 馄饨 餛飩 雲吞'),
  ],
  Filipino: [
    usda('Adobo with rice (Filipino soy-vinegar braised meat)', 1, 'cup (244g)', 244, [181, 17.69, 8.86, 7.94, 0.2, 522, 2.58], 2708958,
      'adobo adobong manok baboy filipino pinoy philippine chicken pork soy vinegar rice asian'),
    usda('Lumpia (Filipino fried spring rolls)', 4, 'small rolls (52g)', 52, [272, 7.58, 27.02, 14.7, 2, 447, 2.438], 2708702,
      'lumpia lumpiang shanghai fried spring rolls spring roll pork filipino pinoy philippine asian'),
    calc('Pancit Bihon (Filipino rice noodles)', 1, 'cup (~215g)',
      { riceNoodles: 130, chickenBreast: 30, cabbage: 30, carrot: 15, oil: 6, soySauce: 8 },
      'pancit bihon pansit bihon canton stir fried rice noodles chicken filipino pinoy philippine asian'),
    calc('Sinigang na Baboy (Filipino sour pork soup)', 1, 'cup (245g)',
      { spareribs: 45, daikon: 30, tomato: 30, spinach: 20, onion: 15, greenBeans: 15, fishSauce: 5 },
      'sinigang na baboy sour tamarind pork soup filipino pinoy philippine asian'),
  ],
  Indian: [
    usda('Chicken Biryani', 1, 'cup (196g)', 196, [104, 7.15, 13.55, 2.38, 1.1, 161, 0.907], 2706538,
      'chicken biryani biriyani briyani biriani murgh spiced rice basmati indian pakistani बिरयानी بریانی', { noSodium: true }),
    usda('Vegetable Biryani', 1, 'cup (172g)', 172, [109, 1.93, 17.91, 3.2, 1.2, 177, 1.705], 2708985,
      'vegetable veg biryani biriyani briyani biriani spiced rice basmati vegetarian indian pakistani बिरयानी بریانی', { noSodium: true }),
    usda('Chicken Curry (Indian-style, no rice)', 1, 'cup (240g)', 240, [107, 6.48, 6.54, 6.48, 1.4, 376, 1.557], 2706437,
      'chicken curry murgh kari masala gravy indian pakistani'),
    usda('Dal (Indian lentils)', 1, 'cup (240g)', 240, [145, 8.6, 19.17, 4.31, 7.5, 309, 2.508], 2707427,
      'dal daal dhal dahl tadka tarka makhani lentils lentil legumes vegetarian indian pakistani दाल'),
    calc('Chana Masala (Indian chickpea curry)', 1, 'cup (~260g)',
      { chickpeas: 160, tomato: 60, onion: 30, oil: 9, garlic: 3 },
      'chana masala channa chole chholay chhole chickpea curry garbanzo vegetarian vegan indian pakistani छोले'),
    usda('Samosa (Indian potato and pea pastry)', 1, 'large (100g)', 100, [310, 5.14, 33.16, 17.47, 1.8, 388, 4.406], 2708730,
      'samosa samosas samoosa sambusa potato pea pastry fried snack appetizer indian pakistani समोसा'),
    usda('Dosa, plain (South Indian rice and lentil crepe)', 1, 'medium (80g)', 80, [210, 5.7, 37.04, 4.05, 1.8, 309, 0.576], 2708347,
      'dosa dosai thosai plain sada crepe rice lentil south indian breakfast दोसा தோசை'),
    usda('Masala Dosa (South Indian crepe with potato filling)', 1, 'medium (267g)', 267, [184, 5.46, 30.8, 4.27, 2.2, 330, 0.583], 2709129,
      'masala dosa dosai thosai potato filling crepe rice lentil south indian breakfast मसाला दोसा மசாலா தோசை'),
    usda('Idli (South Indian steamed rice cakes)', 2, 'pieces (76g)', 76, [128, 6.36, 24.98, 0.35, 5.8, 252, 0.056], 2708346,
      'idli idly idlis steamed rice cakes lentil south indian breakfast इडली இட்லி'),
    usda('Roti / Chapati (Indian whole wheat flatbread)', 1, 'medium, 7" (40g)', 40, [299, 7.85, 46.13, 9.2, 9.7, 298, 3.311], 2707713,
      'roti chapati chapatti chappati phulka rotis flatbread whole wheat bread indian pakistani रोटी'),
    usda('Paratha (Indian layered flatbread)', 1, 'piece (70g)', 70, [326, 6.36, 45.35, 13.2, 9.6, 452, 5.826], 2707715,
      'paratha parotta parantha porotta flatbread layered bread indian pakistani पराठा'),
  ],
  'Mexican & Central American': [
    usda('Tamale (chicken, pork or beef)', 1, 'tamale (140g)', 140, [174, 7.38, 15.8, 9.04, 2.4, 473, 2.69], 2708570,
      'tamale tamales tamal masa corn husk chicken pork beef mexican'),
    usda('Pozole (Mexican hominy and pork soup)', 1, 'cup (245g)', 245, [43, 3.38, 4.59, 1.23, 0.9, 248, 0.279], 2707129,
      'pozole posole rojo verde hominy pork chicken soup stew mexican'),
    usda('Chicken Mole (Mexican chile-chocolate sauce)', 1, 'cup (244g)', 244, [137, 18.97, 3.22, 5.58, 0.3, 542, 1.661], 2706439,
      'chicken mole poblano pollo con mole negro rojo sauce chile chocolate mexican'),
    usda('Chilaquiles (Mexican tortilla chips in salsa)', 1, 'cup (170g)', 170, [195, 10.63, 14.9, 10.67, 2.1, 366, 5.073], 2708505,
      'chilaquiles chilaquile rojos verdes tortilla chips salsa eggs cheese breakfast mexican'),
    usda('Chile Relleno (cheese-stuffed pepper)', 1, 'pepper (143g)', 143, [228, 7.84, 10.38, 17.2, 0.7, 445, 6.103], 2710043,
      'chile relleno chiles rellenos chili relleno stuffed poblano pepper cheese fried mexican'),
    usda('Flautas / Taquitos (chicken)', 2, 'pieces (140g)', 140, [269, 12.53, 31.61, 10.41, 3.3, 491, 3.262], 2708601,
      'flautas flauta taquitos taquito tacos dorados rolled fried tortilla chicken mexican'),
    usda('Sope (masa cake with meat and beans)', 1, 'sope (175g)', 175, [252, 11.41, 16.64, 15.59, 2, 347, 4.643], 2708586,
      'sope sopes gordita gorditas masa corn cake meat beans cheese mexican'),
    usda('Pupusa, cheese (Salvadoran stuffed corn cake)', 1, 'pupusa (100g)', 100, [256, 11.72, 22.39, 13.25, 2.9, 400, 6.479], 2708608,
      'pupusa pupusas de queso cheese loroco masa corn cake salvadoran el salvador'),
    usda('Pupusa, bean and cheese (Salvadoran stuffed corn cake)', 1, 'pupusa (130g)', 130, [229, 5.59, 31.5, 9.01, 5.8, 305, 2.19], 2708609,
      'pupusa pupusas de frijol con queso bean beans cheese masa corn cake salvadoran el salvador'),
    usda('Pupusa, pork and cheese (Salvadoran stuffed corn cake)', 1, 'pupusa (130g)', 130, [232, 11.51, 23.02, 10.43, 2.6, 426, 3.166], 2708610,
      'pupusa pupusas revuelta chicharron pork meat cheese masa corn cake salvadoran el salvador'),
  ],
  'Caribbean & South American': [
    usda('Moros y Cristianos (black beans and rice)', 1, 'cup (170g)', 170, [160, 6.01, 24.42, 4.32, 5, 228, 0.63], 2708994,
      'moros y cristianos gallo pinto casamiento congri black beans and rice beans vegetarian cuban caribbean central american'),
    usda('Tostones / Maduros (fried plantains)', 1, 'cup (170g)', 170, [144, 1.26, 30.87, 3.24, 1.6, 116, 0.388], 2709559,
      'tostones toston maduros patacones platanos fritos plantain plantains fried caribbean puerto rican cuban dominican latin', { noSodium: true }),
    usda('Empanada, beef', 1, 'large (130g)', 130, [333, 12.09, 27.45, 19.2, 1.6, 459, 6.915], 2708711,
      'empanada empanadas de carne pastelillo pastelito beef turnover pastry latin argentinian colombian south american'),
    usda('Empanada, chicken', 1, 'large (130g)', 130, [309, 12.57, 27.45, 16.46, 1.6, 460, 5.634], 2708713,
      'empanada empanadas de pollo pastelillo chicken turnover pastry latin argentinian colombian south american'),
    usda('Arepa con Queso (cheese-stuffed corn cake)', 1, 'arepa (100g)', 100, [256, 11.72, 22.39, 13.25, 2.9, 400, 6.479], 2708608,
      'arepa arepas con queso cheese masa corn cake colombian venezuelan south american latin'),
    usda('Ceviche', 1, 'cup (250g)', 250, [63, 10.53, 3.58, 0.76, 0.5, 149, 0.159], 2706463,
      'ceviche cebiche seviche marinated raw fish seafood shrimp lime peruvian mexican south american latin', { noSodium: true }),
  ],
  African: [
    usda('Injera (Ethiopian flatbread)', 1, 'injera, 12" (127g)', 127, [93, 2.55, 19.39, 0.68, 2.8, 226, 0.177], 2707796,
      'injera enjera teff flatbread sourdough bread ethiopian eritrean african እንጀራ'),
    calc('Doro Wat (Ethiopian chicken stew with egg)', 1, 'cup (~245g)',
      { drumstick: 90, egg: 50, onion: 100, butter: 14 },
      'doro wat wot wet doro chicken stew egg berbere ethiopian eritrean african ዶሮ ወጥ'),
    calc('Jollof Rice (West African tomato rice)', 1, 'cup (~200g)',
      { rice: 155, tomatoSauce: 45, onion: 15, redPepper: 15, oil: 9 },
      'jollof rice jolof jellof tomato rice nigerian ghanaian senegalese west african'),
    usda('Fufu (West African starchy dough)', 1, 'cup (240g)', 240, [166, 1.5, 33.59, 2.99, 3.1, 143, 0.776], 2709568,
      'fufu foofoo fou eba pounded yam cassava swallow nigerian ghanaian west african', { noSodium: true }),
  ],
  'Eastern European & Mediterranean': [
    usda('Pierogi (Polish filled dumplings)', 4, 'pieces (160g)', 160, [195, 5.26, 29.64, 6.14, 0.9, 474, 1.316], 2708720,
      'pierogi pierogies perogies pierogy varenyky vareniki potato cheese dumplings polish ukrainian вареники'),
    usda('Borscht (beet soup)', 1, 'cup (245g)', 245, [20, 0.52, 3.9, 0.37, 0.8, 245, 0.052], 2710105,
      'borscht borsch borshch barszcz beet soup ukrainian russian polish борщ'),
    usda('Golubtsi / Gołąbki (stuffed cabbage rolls)', 2, 'rolls (206g)', 206, [114, 8.3, 8.83, 5.06, 1.3, 338, 1.877], 2706620,
      'golubtsi golabki holubtsi sarma stuffed cabbage rolls beef rice polish ukrainian russian голубцы'),
    usda('Spanakopita (Greek spinach and feta pie)', 1, 'large piece (120g)', 120, [212, 8.27, 10.35, 15.15, 1, 392, 6.55], 2708729,
      'spanakopita spanikopita spanakopitta spinach feta pie phyllo filo pastry greek mediterranean σπανακόπιτα'),
    usda('Moussaka (eggplant and meat casserole)', 1, 'cup (203g)', 203, [96, 7.11, 4.67, 5.53, 1.5, 176, 1.915], 2710144,
      'moussaka mousaka musakka eggplant aubergine lamb beef casserole greek mediterranean turkish μουσακάς', { noSodium: true }),
    usda('Dolma / Dolmades (stuffed grape leaves with rice)', 2, 'large rolls (112g)', 112, [168, 2.28, 13.88, 11.95, 3.1, 166, 1.871], 2709064,
      'dolma dolmas dolmades dolmeh dolmathes warak enab sarma stuffed grape leaves vine leaves rice vegetarian greek turkish lebanese persian middle eastern دلمه', { noSodium: true }),
    usda('Paella (Spanish rice with seafood)', 1, 'cup (240g)', 240, [143, 8.03, 16.44, 4.76, 0.7, 609, 1.005], 2706711,
      'paella de marisco mariscos seafood rice saffron shrimp mussels spanish mediterranean'),
  ],
};

export function toEntry({ name, size, unit, v, k, tags }) {
  const e = { name, servingSize: size, servingUnit: unit };
  for (const [key, x] of Object.entries(v)) {
    e[key] = ['calories', 'sodium'].includes(key) ? r0(x * k)
      : ['fiber', 'saturatedFat'].includes(key) || x * k < 3 ? r1(x * k) : r0(x * k);
  }
  return { ...e, source: 'common', tags: [...new Set(tags.split(' '))].join(' ').toLowerCase() };
}

const js = (x) => (typeof x === 'string' ? `'${x.replace(/'/g, "\\'")}'` : String(x));
const line = (d) => `  { ${Object.entries(toEntry(d)).map(([k, x]) => `${k}: ${js(x)}`).join(', ')} }, // ${d.src}`;

const HEADER = `// named-dishes.js — dishes listed under their own names. GENERATED by
// tools/named-dishes.mjs (which holds every source); edit there, not here.
//
// The real name comes first, then a short plain description: "Pad Krapow (Thai basil
// chicken with rice)". Tags hold other spellings and the name in its own script.
// Sodium is left out where no believable figure exists: most of these are salty, so a
// low guess would mislead. Unknown is never 0.
`;

export const fileText = () => `${HEADER}
export const NAMED_DISHES = [
${Object.entries(SECTIONS).map(([title, dishes]) => `  // ── ${title} ──\n${dishes.map(line).join('\n')}`).join('\n\n')}
];
`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(new URL('../js/named-dishes.js', import.meta.url), fileText());
}

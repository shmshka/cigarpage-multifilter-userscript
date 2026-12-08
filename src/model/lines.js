// Product lines the storefront files under a more specific name than the line a
// smoker would use.
//
// The storefront publishes one parent product per wrapper variation, so the same
// family appears several times: "Rocky Patel The Edge Habano", "...Maduro",
// "...Corojo" and "...Connecticut". Wrapper variants are discrete lines, so a
// stated wrapper word stays part of the line (see lineForParentName). This table
// records the remaining reviewed decisions per parent name, verified one product
// at a time against the catalogue (see tests/unit/line-table.test.cjs).
//
// A key is the parent name exactly as the storefront writes it; the value is the
// line before any stated wrapper word is kept. Keys are compared with brandKey,
// so casing and punctuation drift cannot silently disable an entry. Names that
// are not listed use their own name after packaging and size decorations are
// removed.
//
// Entries also fix the storefront's own typos: "Macanduo" -> "Macanudo",
// "Quorom" -> "Quorum", "Swisher Sweet" -> "Swisher Sweets".

const LINE_OVERRIDES = {
  '1875 Romeo y Julieta': 'Romeo 1875',
  '2012 by Oscar Corojo': '2012 by Oscar',
  '2012 by Oscar Maduro': '2012 by Oscar',
  '2012 by Oscar Sumatra': '2012 by Oscar',
  "ADVentura Blue Eyed Jack's Revenge Maduro": "ADVentura Blue Eyed Jack's Revenge",
  'Aganorsa Leaf Aniversario Connecticut': 'Aganorsa Leaf Aniversario',
  'Aganorsa Leaf Aniversario Maduro': 'Aganorsa Leaf Aniversario',
  'Aganorsa Leaf La Validacion Connecticut': 'Aganorsa Leaf La Validacion',
  'Aganorsa Leaf La Validacion Corojo': 'Aganorsa Leaf La Validacion',
  'Aganorsa Leaf La Validacion Habano': 'Aganorsa Leaf La Validacion',
  'Aganorsa Leaf La Validacion Maduro': 'Aganorsa Leaf La Validacion',
  'Aganorsa Leaf New Cuba Connecticut': 'Aganorsa Leaf New Cuba',
  'Aganorsa Leaf New Cuba Corojo': 'Aganorsa Leaf New Cuba',
  'Aganorsa Leaf New Cuba Maduro': 'Aganorsa Leaf New Cuba',
  'Aganorsa Leaf Rare Leaf Maduro': 'Aganorsa Leaf Rare Leaf',
  'Aganorsa Leaf Signature Selection Maduro': 'Aganorsa Leaf Signature Selection',
  'Aging Room Core Connecticut': 'Aging Room Core',
  'AJ Fernandez Last Call Habano': 'AJ Fernandez Last Call',
  'AJ Fernandez Last Call Maduro': 'AJ Fernandez Last Call',
  'AJ Fernandez New World Cameroon': 'AJ Fernandez New World',
  'AJ Fernandez New World Connecticut': 'AJ Fernandez New World',
  'AJ Fernandez New World Oscuro': 'AJ Fernandez New World',
  'AJ Fernandez San Lotano Requiem Connecticut': 'AJ Fernandez San Lotano Requiem',
  'AJ Fernandez San Lotano Requiem Habano': 'AJ Fernandez San Lotano Requiem',
  'AJ Fernandez San Lotano Requiem Maduro': 'AJ Fernandez San Lotano Requiem',
  'Aksum Claro': 'Aksum',
  'Aksum Maduro': 'Aksum',
  'Alec Bradley Chunk Maduro': 'Alec Bradley Chunk',
  'Alec Bradley Project 40 Maduro': 'Alec Bradley Project 40',
  'Alec Bradley Texas Lancero': 'Alec Bradley Texas',
  'All Saints Dedicacion Habano': 'All Saints Dedicacion',
  'Arturo Fuente Chateau Natural': 'Arturo Fuente Chateau',
  'Arturo Fuente Claro Candela': 'Arturo Fuente Claro',
  'Arturo Fuente Hemingway Maduro': 'Arturo Fuente Hemingway',
  'Arturo Fuente Rosado Sungrown 52 Magnum R 52': 'Arturo Fuente Rosado Sungrown Magnum R',
  'Arturo Fuente Seleccion Dor': "Arturo Fuente Seleccion D'Oro",
  'Asylum 13 Medulla Maduro': 'Asylum 13 Medulla',
  'Asylum 13 Oblongata Maduro': 'Asylum 13 Oblongata',
  'Asylum 867 Zero Robusto': 'Asylum 867 Zero',
  'Asylum Insanity Later Maduro': 'Asylum Insanity Later',
  'Asylum Insidious Connecticut': 'Asylum Insidious',
  'Asylum Insidious Maduro': 'Asylum Insidious',
  'Asylum Schizo Maduro': 'Asylum Schizo',
  'Asylum Schizo Natural': 'Asylum Schizo',
  'Asylum Serenity Now Connecticut': 'Asylum Serenity Now',
  'Belstaff Shade': 'Belstaff Bugatti',
  'Belstaff Sun Grown': 'Belstaff Bugatti',
  'Bolivar Cofradia Oscuro': 'Bolivar Cofradia',
  'Bugatti B5 Dual Torch Lighter': '',
  'Build Your Own 10-Cigar Dime Pack: pick 10 different singles only $45': '',
  'Bush League All-Stars Samplers': '',
  'Cain Daytona Box-Pressed': 'Cain Daytona',
  'Cain Nub Habano by Oliva': 'Cain Nub Habano',
  'Cain Nub Maduro by Oliva': 'Cain Nub Maduro',
  'Caldwell 22 Minutes to Midnight Connecticut': 'Caldwell 22 Minutes to Midnight',
  'Caldwell 22 Minutes to Midnight Criollo': 'Caldwell 22 Minutes to Midnight',
  'Caldwell 22 Minutes to Midnight Habano': 'Caldwell 22 Minutes to Midnight',
  'Caldwell 22 Minutes to Midnight Maduro': 'Caldwell 22 Minutes to Midnight',
  "Caldwell Blind Man's Bluff Connecticut": "Caldwell Blind Man's Bluff",
  "Caldwell Blind Man's Bluff Maduro": "Caldwell Blind Man's Bluff",
  'Caldwell Long Live the Queen Maduro': 'Caldwell Long Live the Queen',
  'Caldwell Lost & Found Blue Collar Habano': 'Caldwell Lost & Found Blue Collar',
  'Caldwell Lost & Found Blue Collar Maduro': 'Caldwell Lost & Found Blue Collar',
  'Camacho Scorpion Fumas Connecticut': 'Camacho Scorpion Fumas',
  'Camacho Scorpion Fumas Sungrown': 'Camacho Scorpion Fumas',
  'Casa 1910 Mexigars Colorado': 'Casa 1910 Mexigars',
  'Casa Fernandez Miami Reserva Corojo': 'Casa Fernandez Miami Reserva',
  'Casa Fernandez Miami Reserva Maduro': 'Casa Fernandez Miami Reserva',
  "Chillin' Moose Bull Moose Maduro": "Chillin' Moose Bull Moose",
  'Class 34 Blend No. 06 Nicaraguan 4x60': 'Class 34 Blend No. 06 Nicaraguan',
  'Costa Sunglasses': '',
  'Crowned Heads Mil Dias Maduro': 'Crowned Heads Mil Dias',
  'Crux Epicure Habano': 'Crux Epicure',
  'Crux Epicure Maduro': 'Crux Epicure',
  'Crux Marblehead Maduro': 'Crux Marblehead',
  'Cuesta Rey Centenario Maduro': 'Cuesta Rey Centenario',
  'Curivari Reserve Limitada Cafe': 'Curivari Reserva Limitada Cafe',
  'Dapper El Borracho Maduro': 'Dapper El Borracho',
  'Dapper El Borracho Natural': 'Dapper El Borracho',
  'Dapper La Madrina Habano': 'Dapper La Madrina',
  'Dapper La Madrina Shade': 'Dapper La Madrina',
  'Davidoff Classic Dominican Maduro Primeros': 'Davidoff Classic Dominican Maduro',
  'Davidoff Classic Dominican Primeros': 'Davidoff Classic Dominican',
  'DBL El Final Cameroon': 'DBL El Final',
  'DBL El Final Connecticut': 'DBL El Final',
  'Dentuso Original Folding Knife': '',
  'Diesel Vintage Series Maduro': 'Diesel Vintage Series',
  'Dominican Overruns Cameroon': 'Dominican Overruns',
  'Dominican Overruns Connecticut': 'Dominican Overruns',
  'Dominican Overruns Habano': 'Dominican Overruns',
  'Dominican Overruns Maduro': 'Dominican Overruns',
  'Drew Estate Chateau Real Maduro': 'Drew Estate Chateau Real',
  'Drew Estate Cigarillos Tins': '',
  'Drew Estate Factory Smokes Connecticut Shade': 'Drew Estate Factory Smokes',
  'Drew Estate Factory Smokes Maduro Bundles': 'Drew Estate Factory Smokes',
  'Drew Estate Factory Smokes Sun Grown': 'Drew Estate Factory Smokes',
  'Drew Estate Factory Smokes Sweet': 'Drew Estate Factory Smokes',
  'Drew Estate Isla Del Sol Maduro': 'Drew Estate Isla Del Sol',
  'Drew Estate Isla Del Sol Sun Grown': 'Drew Estate Isla Del Sol',
  'Drew Estate Liga Undercrown Maduro': 'Drew Estate Liga Undercrown',
  'Drew Estate Liga Undercrown Shade': 'Drew Estate Liga Undercrown',
  'Dunbarton Red Meat Lovers Beef Stick': 'Dunbarton Red Meat Lovers',
  'Dunbarton Red Meat Lovers Filet Mignon': 'Dunbarton Red Meat Lovers',
  'Dunbarton Red Meat Lovers Ribeye': 'Dunbarton Red Meat Lovers',
  'E.P. Carrillo Essence Connecticut': 'E.P. Carrillo Essence',
  'E.P. Carrillo Essence Maduro': 'E.P. Carrillo Essence',
  'E.P. Carrillo Essence Sumatra': 'E.P. Carrillo Essence',
  'E.P. Carrillo Inch Maduro': 'E.P. Carrillo Inch',
  'El Galan Habano Campestre': 'El Galan Campestre',
  'El Titan de Bronze Seleccion de La Casa Connecticut': 'El Titan de Bronze Seleccion de La Casa',
  'El Titan de Bronze Seleccion de La Casa Habano': 'El Titan de Bronze Seleccion de La Casa',
  'El Titan de Bronze Seleccion de La Casa Maduro': 'El Titan de Bronze Seleccion de La Casa',
  'El Viejo Continente Maduro': 'El Viejo Continente',
  'Emilio Cigars Suave Maduro': 'Emilio Cigars Suave',
  'Espinosa Knuckle Sandwich Connecticut': 'Espinosa Knuckle Sandwich',
  'Espinosa Knuckle Sandwich Habano': 'Espinosa Knuckle Sandwich',
  'Espinosa Knuckle Sandwich Maduro': 'Espinosa Knuckle Sandwich',
  'Esteban Carreras 10 Anos Maduro': 'Esteban Carreras 10 Anos',
  'Esteban Carreras Bloodline Habano': 'Esteban Carreras Bloodline',
  'Esteban Carreras Bloodline Maduro': 'Esteban Carreras Bloodline',
  'Esteban Carreras Chupacabra Habano': 'Esteban Carreras Chupacabra',
  'Esteban Carreras Chupacabra Maduro': 'Esteban Carreras Chupacabra',
  'Esteban Carreras Covenant Maduro': 'Esteban Carreras Covenant',
  "Esteban Carreras Dictator's Hand Maduro": "Esteban Carreras Dictator's Hand",
  'Esteban Carreras Mr. Brownstone Maduro': 'Esteban Carreras Mr. Brownstone',
  'Esteban Carreras Mr. Brownstone Natural': 'Esteban Carreras Mr. Brownstone',
  'Excalibur Robusto 12-Cigar Fresh Packs': 'Hoyo de Monterrey Excalibur',
  'Factory Direct Reserva Habano': 'Factory Direct Reserva',
  'Ferio Tego Metropolitan Connecticut': 'Ferio Tego Metropolitan',
  'Ferio Tego Metropolitan Habano': 'Ferio Tego Metropolitan',
  'Ferio Tego Metropolitan Maduro': 'Ferio Tego Metropolitan',
  'Ferio Tego Metropolitan Selection Host': '',
  'Ferio Tego Metropolitan Selection Host Hobart Maduro': '',
  'Flor de las Antillas Maduro': 'Flor de las Antillas',
  'Flor de Oliva Gigante': 'Flor de Oliva',
  'Fugazi Cigar of the Year - Compare to Cuban Cohiba Behike': 'Fugazi Cigar of the Year',
  'Game by Garcia y Vega Cigarillos': 'Game by Garcia y Vega',
  'Grande y Gordo Nicaragua Connecticut': 'Grande y Gordo Nicaragua',
  'Grande y Gordo Nicaragua Habano': 'Grande y Gordo Nicaragua',
  'Grande y Gordo Nicaragua Maduro': 'Grande y Gordo Nicaragua',
  'Graycliff Artisan Pinstripe Connecticut': 'Graycliff Artisan Pinstripe',
  'Graycliff Artisan Triple-Wrapper': '',
  'Graycliff Nicaragua Maduro': 'Graycliff Nicaragua',
  'Gurkha Crest Connecticut': 'Gurkha Crest',
  'Gurkha Crest Maduro': 'Gurkha Crest',
  'Gurkha Ghost Connecticut': 'Gurkha Ghost',
  'Gurkha Legend Maduro': 'Gurkha Legend',
  'Gurkha Master Select Maduro': 'Gurkha Master Select',
  'Gurkha Royal Challenge Connecticut': 'Gurkha Royal Challenge',
  'Gurkha Royal Challenge Maduro': 'Gurkha Royal Challenge',
  'Gurkha Triple Black Maduro': 'Gurkha Triple Black',
  'H. Upmann 1844 Vintage Cameroon': 'H. Upmann 1844 Vintage',
  'H. Upmann Nicaragua Heritage by AJ Fernandez Corona':
    'H. Upmann Nicaragua Heritage by AJ Fernandez',
  'Havana Q by Quorom': 'Havana Q by Quorum',
  'Hoyo de Monterrey Excalibur Maduro': 'Hoyo de Monterrey Excalibur',
  'HVC Cerro Maduro': 'HVC Cerro',
  'HVC Cerro Natural': 'HVC Cerro',
  'HVC Hot Cake Connecticut': 'HVC Hot Cake',
  'HVC Hot Cake Maduro': 'HVC Hot Cake',
  'HVC Seleccion No.1 Maduro': 'HVC Seleccion No.1',
  'Illusione Cigares Prive Corojo': 'Illusione Cigares Prive',
  'Illusione Classic Cruzado': 'Illusione Cruzado',
  'Illusione Gigantes Connecticut': 'Illusione Gigantes',
  'Illusione Original Documents Corojo': 'Illusione Original Documents',
  'Illusione Original Documents Habano': 'Illusione Original Documents',
  'Illusione Original Documents Maduro': 'Illusione Original Documents',
  'Illusione Rothchildes Connecticut': 'Illusione Rothchildes',
  'Jaime Garcia Reserva Especial Connecticut': 'Jaime Garcia Reserva Especial',
  'Jas Sum Kral Toothpick 2.0 Connecticut': 'Jas Sum Kral Toothpick 2.0',
  'Jas Sum Kral Tyrannical Buc Maduro': 'Jas Sum Kral Tyrannical Buc',
  'JFR 20th Anniversary Maduro': 'JFR 20th Anniversary',
  'JFR Lunatic Habano': 'JFR Lunatic',
  'JFR Lunatic Loco Maduro': 'JFR Lunatic Loco',
  'JFR Lunatic Maduro': 'JFR Lunatic',
  'Kristoff Kristania Maduro': 'Kristoff Kristania',
  'Kristoff Premium Selection Maduro': 'Kristoff Premium Selection',
  'Kristoff Premium Selection Natural': 'Kristoff Premium Selection',
  'Kristoff Signature Series PCA': 'Kristoff Signature Series',
  'La Aurora 100 Anos Connecticut Broadleaf': 'La Aurora 100 Anos',
  'La Aurora 100 Anos Corojo': 'La Aurora 100 Anos',
  'La Aurora Cazadores Claro': 'La Aurora Cazadores',
  'La Aurora Cazadores Maduro': 'La Aurora Cazadores',
  'La Aurora Preferidos 1903 Tubos': 'La Aurora Preferidos 1903',
  'La Flor Dominicana Air Bender Maduro': 'La Flor Dominicana Air Bender',
  'La Flor Dominicana Oro Natural': 'La Flor Dominicana Oro',
  'La Flor Dominicana Reserve Especial Maduro': 'La Flor Dominicana Reserve Especial',
  'La Flor Dominicana Suave (Old Packaging)': 'La Flor Dominicana Suave',
  'La Flor Dominicana Tins': 'La Flor Dominicana El Carajos',
  'La Flor Dominicana El Carajon': 'La Flor Dominicana El Carajos',
  'La Gloria Cubana Serie R Black Maduro': 'La Gloria Cubana Serie R Black',
  'La Gloria Cubana Serie R Esteli Maduro': 'La Gloria Cubana Serie R Esteli',
  'La Gloria Cubana Serie R Maduro': 'La Gloria Cubana Serie R',
  'La Gloria Cubana Serie R Natural': 'La Gloria Cubana Serie R',
  'La Gloria Cubana Serie S Maduro': 'La Gloria Cubana Serie S',
  'La Palina 90+ Rated 2nds Habano': 'La Palina 90+ Rated 2nds',
  'La Palina 90+ Rated 2nds Maduro': 'La Palina 90+ Rated 2nds',
  'Leaf by Oscar Connecticut': 'Leaf by Oscar',
  'Leaf by Oscar Corojo': 'Leaf by Oscar',
  'Leaf by Oscar Maduro': 'Leaf by Oscar',
  'Leaf by Oscar Sumatra': 'Leaf by Oscar',
  'Les Fines Lames Le Feu Brick': '',
  'Liga Privada Unico Serie Dirty Rat': 'Liga Privada Unico Serie',
  'M by Macanduo Espresso': 'M by Macanudo Espresso',
  'Mayflower Dawn of America Toro Tubo': 'Mayflower Dawn of America',
  'Ministry of Cigars': '',
  'Ministry of Cigars: Alec Bradley Project 40 Robusto': '',
  'Ministry of Cigars: Blackened M81 Grip': '',
  'Ministry of Cigars: Kristoff Vengeance Toro': '',
  'Ministry of Cigars: The Natural Prime Grip': '',
  'Ministry of Cigars: West Tampa Tobacco Co. Black Grip': '',
  'Montecristo 1935 Anniversary Edición Doble Diamante Red':
    'Montecristo 1935 Anniversary Edición Doble Diamante',
  'Montecristo Espada Conquistador': 'Montecristo Espada',
  'Montecristo White Toro': 'Montecristo White',
  'NACSA Overruns Connecticut': 'NACSA Overruns',
  'Nica Rustica by Drew Estate Connecticut Broadleaf': 'Nica Rustica by Drew Estate',
  'Nica Rustica by Drew Estate Connecticut Shade': 'Nica Rustica by Drew Estate',
  'Nicaraguan Overruns Connecticut': 'Nicaraguan Overruns',
  'Nicaraguan Overruns Habano': 'Nicaraguan Overruns',
  'Nicaraguan Overruns Maduro': 'Nicaraguan Overruns',
  'Nub Box-Pressed': '',
  'Nub Nuance Double Roast (Café Macchiato)': 'Nub Nuance Double Roast',
  'Nub Nuance Single Roast (Café Cappuccino)': 'Nub Nuance Single Roast',
  'Nub Nuance Triple Roast (Café Espresso)': 'Nub Nuance Triple Roast',
  'Nub Tubos': '',
  'Oakley Sunglasses': '',
  'Oliva 2nds Habano 2HAB': 'Oliva 2nds Habano',
  'Oliva Serie G Maduro': 'Oliva Serie G',
  'Oliva Serie O Maduro': 'Oliva Serie O',
  'Oliva Serie V Maduro': 'Oliva Serie V',
  'Oliva Serie V Melanio Maduro': 'Oliva Serie V Melanio',
  'Oliveros Gran Retorno Connecticut': 'Oliveros Gran Retorno',
  'Oliveros Gran Retorno Habano': 'Oliveros Gran Retorno',
  'Oliveros Gran Retorno Maduro': 'Oliveros Gran Retorno',
  'Oscar Valladares McFly Natural': 'Oscar Valladares McFly',
  'Oscar Valladares Super Fly Connecticut': 'Oscar Valladares Super Fly',
  'Padilla Fumas Connecticut': 'Padilla Fumas',
  'Padilla Fumas Habano': 'Padilla Fumas',
  'Padilla Fumas Maduro': 'Padilla Fumas',
  'Padilla La Terraza Connecticut': 'Padilla La Terraza',
  'Padilla La Terraza Maduro': 'Padilla La Terraza',
  'Padilla Reserva Oscuro': 'Padilla Reserva',
  'Padilla San Andres Dirty Dozen': 'Padilla San Andres',
  Partagas: 'Partagas Classic',
  'Partagas Maduro': 'Partagas Classic',
  'PDR 1878 Recordando a Santiago Maduro': 'PDR 1878 Recordando a Santiago',
  'PDR 1878 Recordando a Santiago Natural': 'PDR 1878 Recordando a Santiago',
  'PDR 1878 Recordando a Santiago Sun Grown': 'PDR 1878 Recordando a Santiago',
  'Penn Standard Double Standard': '',
  'Penn Standard LE Stars &amp; Stripes Salamone': 'Penn Standard LE Stars & Stripes',
  'Perdomo 20th Anniversary Connecticut': 'Perdomo 20th Anniversary',
  'Perdomo 20th Anniversary Maduro': 'Perdomo 20th Anniversary',
  'Perdomo 20th Anniversary Sun Grown': 'Perdomo 20th Anniversary',
  'Perdomo 30th Anniversary Connecticut': 'Perdomo 30th Anniversary',
  'Perdomo 30th Anniversary Maduro': 'Perdomo 30th Anniversary',
  'Perdomo 30th Anniversary Sun Grown': 'Perdomo 30th Anniversary',
  'Perdomo Champagne': 'Perdomo Reserve Champagne',
  'Perdomo Double Aged 12 Year Vintage Connecticut': 'Perdomo Double Aged 12 Year Vintage',
  'Perdomo Double Aged 12 Year Vintage Maduro': 'Perdomo Double Aged 12 Year Vintage',
  'Perdomo Double Aged 12 Year Vintage Sun Grown': 'Perdomo Double Aged 12 Year Vintage',
  'Perdomo Habano Bourbon Barrel-Aged Connecticut': 'Perdomo Habano Bourbon Barrel-Aged',
  'Perdomo Habano Bourbon Barrel-Aged Maduro': 'Perdomo Habano Bourbon Barrel-Aged',
  'Perdomo Habano Bourbon Barrel-Aged Sun Grown': 'Perdomo Habano Bourbon Barrel-Aged',
  'Perdomo Inmenso Seventy Maduro': 'Perdomo Inmenso Seventy',
  'Perdomo Legacy Connecticut': 'Perdomo Legacy',
  'Perdomo Legacy Maduro': 'Perdomo Legacy',
  'Perdomo Legacy Shade Grown': 'Perdomo Legacy',
  'Perdomo Lot 23 Connecticut': 'Perdomo Lot 23',
  'Perdomo Lot 23 Maduro': 'Perdomo Lot 23',
  'Perdomo Lot 23 Natural Sun Grown': 'Perdomo Lot 23',
  'Perdomo Reserve 10th Anniversary Box-Pressed Maduro':
    'Perdomo Reserve 10th Anniversary Box-Pressed',
  'Perdomo Reserve 10th Anniversary Box-Pressed Sun Grown':
    'Perdomo Reserve 10th Anniversary Box-Pressed',
  'Pichardo Clasico Maduro': 'Pichardo Clasico',
  'Pichardo Clasico Natural': 'Pichardo Clasico',
  'Pichardo Clasico Sumatra': 'Pichardo Clasico',
  'Plasencia Alma Fuerte Colorado': 'Plasencia Alma Fuerte',
  'Punch Clasico Maduro': 'Punch Clasico',
  'Punch Knuckle Buster Maduro': 'Punch Knuckle Buster',
  'Punch Knuckle Buster Shade': 'Punch Knuckle Buster',
  'Pure Craft Salomon': 'Pure Craft',
  'Puros Indios Connecticut': 'Puros Indios',
  'Puros Indios Habano': 'Puros Indios',
  'Puros Indios Maduro': 'Puros Indios',
  'Quesada Reserva Privada Oscuro': 'Quesada Reserva Privada',
  'Rare Fare Friday! Log in for Page Plus exclusive pricing.': '',
  'Ray-Ban Sunglasses': '',
  'Rocky Patel Catch 22 Connecticut': 'Rocky Patel Catch 22',
  'Rocky Patel Shade Connecticut': 'Rocky Patel Shade',
  'Rocky Patel Special-Aged Tubo': '',
  'Rocky Patel The Edge 2nds Connecticut': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge 2nds Corojo': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge 2nds Habano': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge 2nds Maduro': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge 2nds Sumatra': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge Connecticut': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Connecticut Robusto Extra': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Corojo': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Habano': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Maduro': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Sumatra': 'Rocky Patel The Edge',
  'Rocky Patel Twentieth Cigars': 'Rocky Patel Twentieth',
  'RoMa Craft CroMagnon PA Broadleaf': 'RoMa Craft CroMagnon PA',
  'Romeo y Julieta Aniversario Connecticut': 'Romeo y Julieta Aniversario',
  'Saint Luis Rey Serie G Maduro': 'Saint Luis Rey Serie G',
  'Saint Luis Rey Serie G Natural': 'Saint Luis Rey Serie G',
  'Scratch Blends Retrohale Serie': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Retrohale Series #1 - (6"x52)': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Retrohale Series #2 - (6"x52)': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Retrohale Series #3 - (6"x52)': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Serie Retrohale: #1': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Serie Retrohale: #2': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Serie Retrohale: #3': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Volume 1 - (5.2"x50)': 'Scratch Blends Volume 1',
  'Scratch Blends Volume 12 - (6"x54)': 'Scratch Blends Volume 12',
  'Scratch Blends Volume 13 - (6.5"x54)': 'Scratch Blends Volume 13',
  'Scratch Blends Volume 14 - (6"x54)': 'Scratch Blends Volume 14',
  'Scratch Blends Volume 15 - (6"x54)': 'Scratch Blends Volume 15',
  'Scratch Blends Volume 16 - (6.5"x55)': 'Scratch Blends Volume 16',
  'Scratch Blends Volume 17 - (6"x54)': 'Scratch Blends Volume 17',
  'Scratch Blends Volume 18 - (5"x56)': 'Scratch Blends Volume 18',
  'Scratch Blends Volume 2 - (6"x52)': 'Scratch Blends Volume 2',
  'Scratch Blends Volume 3 - (6"x52)': 'Scratch Blends Volume 3',
  'Scratch Blends Volume 7 - (6"x54) Box Pressed': 'Scratch Blends Volume 7',
  'Scratch Blends Volume 8 - (6"x56)': 'Scratch Blends Volume 8',
  'Scratch Blends Volume 9 - (6"x54)': 'Scratch Blends Volume 9',
  'Swisher Sweet Original': 'Swisher Sweets Original',
  'Tatuaje Cojonu 2015 Broadleaf': 'Tatuaje Cojonu 2015',
  'Tatuaje Cojonu 2018 Broadleaf': 'Tatuaje Cojonu 2018',
  'Tatuaje Nicaragua 7th Broadleaf': 'Tatuaje Nicaragua 7th',
  'The Oscar Connecticut': 'The Oscar',
  'The Oscar Habano': 'The Oscar',
  'The Oscar Maduro': 'The Oscar',
  'The Wise Man Corojo': 'The Wise Man',
  'The Wise Man Maduro': 'The Wise Man',
  'Tres Amigos Habano Dirty Dozen Pack': 'Tres Amigos Habano',
  'Vector Guardian': '',
  'Vega Magna': 'Casa Magna Vega',
  'Vega Magna Toro': 'Casa Magna Vega',
  'Warped Corto Maduro': 'Warped Corto',
  'Warped Isla del Cocodrilo Blanco': 'Warped Isla del Cocodrilo',
  'Wild Hunter by Oscar Oscuro': 'Wild Hunter by Oscar',
  'Yeti Rambler Tumbler': '',
};

// Lookup by the same comparator brand names use, built once.
const LINE_OVERRIDE_BY_KEY = (() => {
  const map = new Map();
  for (const [name, line] of Object.entries(LINE_OVERRIDES)) {
    map.set(brandKey(name), line);
  }
  return map;
})();

// Words that name a wrapper, normalised the way nameTokens below reads them.
// WRAPPER_WORDS lives in parse.js, which the build ships first; the guard keeps
// this file readable on its own if it is ever loaded outside that order.
const WRAPPER_TOKEN_SET = new Set(
  (typeof WRAPPER_WORDS !== 'undefined' ? WRAPPER_WORDS : []).map(word =>
    String(word)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
  )
);

function nameTokens(text) {
  return String(text == null ? '' : text)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

// Wrapper words the parent states that the reviewed line dropped, in the order
// the parent states them. "Oliva Serie G Maduro" reviewed as "Oliva Serie G"
// becomes "Oliva Serie G Maduro" again: the Maduro is a different line from the
// bare Serie G, and the title fallback (lineNameFor) already kept it that way.
function withWrapperWords(parentName, line) {
  if (!line) return line;
  const kept = new Set(nameTokens(line).map(token => token.toLowerCase()));
  const missing = [];
  for (const token of nameTokens(parentName)) {
    const key = token.toLowerCase();
    if (!WRAPPER_TOKEN_SET.has(key) || kept.has(key)) continue;
    kept.add(key);
    // Canonical case, so a lower-cased or shouted parent name does not leak
    // into the line ("Rocky Patel The Edge habano").
    missing.push(key.charAt(0).toUpperCase() + key.slice(1));
  }
  return missing.length ? line + ' ' + missing.join(' ') : line;
}

function resolveParentLine(parentName, keepWrapperWords) {
  const raw = cleanBrand(String(parentName == null ? '' : parentName))
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  // Check the stated name before stripping packaging. Some reviewed decisions are
  // "no line" precisely because the name says "Samplers" or "Tins".
  const name = stripNameDecorations(raw);
  if (!name) return '';
  const direct = LINE_OVERRIDE_BY_KEY.get(brandKey(raw));
  const line =
    direct !== undefined
      ? direct
      : (() => {
          const override = LINE_OVERRIDE_BY_KEY.get(brandKey(name));
          return override === undefined ? name : override;
        })();
  return keepWrapperWords ? withWrapperWords(name, line) : line;
}

// The line for a parent product name: the reviewed correction when there is one,
// otherwise the storefront's own name for the product family. A wrapper word the
// parent states stays part of the line, so wrapper variants are discrete lines.
function lineForParentName(parentName) {
  return resolveParentLine(parentName, true);
}

// The same resolution without the wrapper word. Only the panel's legacy purge
// check uses it, so a line hidden before wrapper variants were split stays
// hidden instead of silently reappearing.
function foldedLineForParentName(parentName) {
  return resolveParentLine(parentName, false);
}

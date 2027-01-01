# Planstratiq

Web aplikacija za planiranje kuće ili stana: nacrtaj tlocrt (ili ga precrtaj sa slike nacrta),
pomiči zidove dok mjere ne sjednu, opremi prostorije namještajem stvarnih dimenzija i prošeći
kroz svoj budući dom u 3D-u. Radi u pregledniku, bez instalacije.

**Otvori aplikaciju:** https://damjanovluka-ui.github.io/planstratiq-app/

## Što sve radi

**Projekti**
- Početni ekran s projektima (spremaju se automatski u preglednik; slike nacrta u IndexedDB, pa se ne gube ni kod velikih skenova), predlošcima kuće i stana i praznim papirom.
- Kopiranje, preimenovanje, brisanje, spremanje projekta kao datoteke i otvaranje na drugom računalu.

**Tlocrt (2D)**
- Izgled pravog arhitektonskog nacrta: šrafirani nosivi zidovi, kote s kosinama, natpisi prostorija s neto površinom i vrstom poda, simboli namještaja.
- *Prostorija:* povuci pravokutnik, zidovi se sami spajaju sa susjednima.
- *Zidovi:* klik po klik, hvatanje na kutove 0/45/90° i postojeće točke; upiši duljinu (npr. `4,25`) i Enter za točnu mjeru.
- Prostorije se **prepoznaju same** iz zatvorenih zidova (i nepravilnih oblika); zidovi se dijele na T-spojevima i križanjima.
- Pomicanje zida povlačenjem (spojeni zidovi prate), pomicanje kuta, pomicanje cijele prostorije.
- Vrata, prozori, balkonska vrata i prolazi; šarke i smjer otvaranja vrata.
- **Izvedbe otvora**: vrata krilna, dvokrilna, klizna (po zidu, s vodilicom), klizna u zid i harmonika; prozori krilni, klizni i fiksni; balkonska vrata krilna ili klizna stijena – s pravim simbolima na tlocrtu i otvaranjem u 3D-u.
- Alat za mjerenje, mjerilo, zoom prema mišu, pinch-zoom na dodir; povlačenje praznog papira ili strelice (bez odabira) pomiču nacrt.
- **Bilješke** (alat N): tekst na žutom (ili drugom) papiriću na tlocrtu, povlači se, uređuje u svojstvima i ispisuje u PDF-u.
- **Detaljne kote** (ravnalo uz zoom, uključeno zadano): unutarnje mjere svake prostorije po licima zidova, lanac kota uz vanjske zidove (zid – otvor – zid) i oznaka svakog otvora širina/visina u cm, kod prozora i parapet (npr. `120/140 p 90`). Ulaze i u PDF.
- **Presjek kuće** (alat S): klikni dvije točke kroz kuću i otvori se presjek A–A – presječeni zidovi s otvorima, ploče (s otvorom za stubište), stubište, namještaj, krov, teren, kote poda (±0,00, +2,95…), sljeme i svijetle visine. Oznaka A na tlocrtu ga ponovno otvara; smjer pogleda se okreće. Presjek ide i u PDF kao zaseban list u mjerilu.
- **Opremi prostoriju** (u svojstvima prostorije): spavaća, dnevni boravak, blagovaonica, dječja, radna soba, kupaonica ili predsoblje – namještaj se sam slaže uz zidove, mimo vrata i prozora, bez sudaranja, u odabranom stilu.
- **Kuhinja kao sklop**: kuhinja uz jedan zid, L, U ili L s otokom – donji i gornji elementi, radna ploča, sudoper, ploča za kuhanje i hladnjak; ispod prozora samo donji elementi, vrata se zaobilaze.
- Učitavanje slike nacrta kao podloge i kalibracija mjerila (dvije točke + stvarna udaljenost).
- **Automatsko prepoznavanje nacrta**: iz slike se prepoznaju zidovi (s debljinom), vrata i prozori i ucrtaju u tlocrt; mjerilo se procijeni iz širine vrata ili upiše ukupna širina zgrade s kote. Radi u pregledniku (`web/psqdetect.js`), najbolje za nacrte s vodoravnim i okomitim, ispunjenim ili šrafiranim zidovima.
- **PDF nacrti i nagnuti skenovi**: nacrt se može učitati i kao PDF (prva stranica se iscrta u visokoj rezoluciji), a nagnut sken ili fotografija automatski se izravna (do ±6°).

**Etaže**
- Podrum, prizemlje i katovi: svaka etaža ima svoje zidove, prostorije i namještaj; kota poda računa se sama (svijetla visina + 25 cm ploče).
- Novi kat preuzima vanjske zidove etaže ispod; na tlocrtu se etaža ispod vidi prozirno (plavo), a kutovi joj služe za hvatanje.
- **Podrum**: vanjski zidovi su beton (ili odabrana donja obloga), prozori ispod razine terena dobiju betonski svjetlarnik s rešetkom; kad se gleda podrum, tlo se sakrije, a razina terena ostane kao prozirna ploha. Dodavanje i brisanje podruma ne pomiče prizemlje (prizemlje je uvijek na ±0; stari projekti se sami poprave).
- Stubište (ravno, L s podestom ili zavojito) postavljeno u prizemlju automatski probija otvor u ploči kata u obliku stubišta; u 3D šetnji (prvo i treće lice) stubama se hoda gore-dolje između etaža.
- **Provjera stubišta**: upozorenje kad je kosi strop potkrovlja iznad stuba niži od 2 m, kad na katu iznad otvora stoji namještaj ili prolazi zid, kad stubište ne vodi nikamo i kad je prestrmo ili preblago (pravilo koraka 2h + b, broj i visina stepenica).
- **Potkrovlje** („Dodaj potkrovlje” u izborniku etaža): obodni zidovi su koljenski zid (zadano 1,2 m), krov počinje na njegovom vrhu, a strop je kosi – bijela obloga ispod krova. Unutarnji pregradni zidovi idu do kosog stropa i sami se odrežu po krovu (zabatni oblik).
  - Svi zidovi potkrovlja idu do krova i režu se po stvarnoj plohi krova (i u L/T kućama gdje se krila spajaju): unutarnji do kosog stropa, vanjski do pokrova – zabat je pravi zid, pa prozor na zabatu smije ići visoko. Dijelovi krovova koji su ušli u susjedno krilo ne vide se iznutra.
  - Upozorenja: objekt viši od kosog stropa iznad sebe i prozor/vrata koji sežu iznad kosog stropa. Automatsko opremanje ne stavlja previsoke objekte, a kuhinja pod niskim stropom dobije niže gornje elemente (i bez visokog hladnjaka).
  - Na tlocrtu je niski dio prostorije šrafiran (svjetlije ispod 2 m, tamnije ispod 1 m), a uz površinu piše korisna površina (≥ 2 m računa se cijela, 1–2 m pola, ispod 1 m ništa); isto u panelu prostorije.
  - Krovni prozor (Predsoblje i ostalo → Krovni prozor): postavi se točno gdje ga pustiš, okrene niz pad krova; u 3D sjedi u ravnini krova, a iznutra se vidi svijetlo okno sa špaletom i ručkom.
  - Krovna kućica / frčkica (Predsoblje i ostalo): sama se poravna s vanjskim zidom potkrovlja; dvostrešni krović, prozor u pročelju, obrazi do krova, a u krovu je otvor. Ispod nje je strop viši (tlocrt, korisna površina i upozorenja to znaju).
- U 3D-u izvana prikazuju se etaže do odabrane (presjek), ili sve etaže s krovom na najvišoj.

**Namještaj i okućnica**
- **Stvarni proizvodi trgovina**: ~680 proizvoda IKEA, JYSK i Emmezeta (naziv, mjere, cijena, poveznica na proizvod), filtar po trgovini; boje istog proizvoda grupirane su u jedan model. Kod dijela IKEA proizvoda dubina ili visina su procijenjene (oznaka „mjere okvirne”). Podaci: `web/retail/products.csv`.
- Katalog s **~24.600 varijanti u 464 modela**: ~90 vrsta namještaja i opreme × 8 stilova (skandinavski, moderni, klasični, industrijski, rustikalni, minimalistički, boho, retro) × veličine × boje × izvedbe nogu. Realne mjere, okvirne cijene, 3D sličice.
- **Izbornik kataloga**: početna stranica s trgovinama (IKEA, JYSK, Emmezeta, Planstratiq katalog i uvezene trgovine – broj proizvoda i brzi ulaz u kategorije), prostorijama i nedavno korištenim. U popisu se kombiniraju trgovina i kategorija (s brojem proizvoda), pretraga traži unutar odabrane trgovine, a detalj proizvoda nudi „Slično u drugim trgovinama” po cijeni.
- Filtri po stilu, poredak po cijeni; detalj modela s odabirom veličine, boje i nogu.
- **Uvoz kataloga trgovine** (CSV ili JSON): naziv, mjere, cijena, boja, link na proizvod i GLB 3D model. Vrsta namještaja se prepoznaje iz naziva. Predložak CSV-a preuzima se iz kataloga.
- **Dekoracija** (nova kategorija): zidna, okrugla i podna ogledala, uokvirene slike i galerija od tri okvira, zidne police s ukrasima, zavjese i prozirne zavjese (od stropa do poda), zidni sat, vaza s cvijećem i ukrasi koji stoje na stolu ili komodi, paravan, pletene košare, velike sobne biljke, tepih staza, stalak za kapute. Zidni predmeti se sami prislone uz zid na pravoj visini i ne smetaju namještaju.
- **Kupaonica i kuhinja – dodatno**: walk-in tuš sa staklenom stijenom, samostojeća kada, viseći WC, bide, dvostruki umivaonik, ogledalo s ormarićem i svjetlom; gornji kuhinjski elementi (otvaraju se), napa do stropa, visoki element s pećnicom i mikrovalnom, hladnjak za vino, mali aparati na radnoj ploči.
- **Okućnica i vrt – dodatno**: vrtne svjetiljke (pale se, svijetle noću), sjenica, jacuzzi, vrtni tuš, kameno ognjište s vatrom, vanjska kuhinja, vrtna klupa, viseća mreža, grmlje i cvjetni grmovi, žardinjere, visoke gredice za povrće, fontana, pješčanik, šljunčana staza, kante za otpad i poštanski sandučić.
- Povuci objekt na tlocrt ili u 3D; uz zid se sam okrene leđima prema zidu.
- Rotacija ručicom (korak 15°), strelice za pomak 1 cm, dupliciranje, promjena mjera i boje.
- **Električne instalacije** (kategorija u katalogu): utičnice (jednostruke, dvostruke, iznad radne ploče), prekidači, TV i mrežne utičnice, rasvjetna mjesta na stropu – sami se prislone uz zid na pravoj visini, imaju standardne simbole na tlocrtu, vide se u 3D-u, a broj komada i okvirna cijena su u „Pregled i cijene”.
- **Rasvjeta i utičnice jednim klikom** (Svojstva projekta ili prostorije): u svaku prostoriju stropno svjetlo u sredini, prekidač uz vrata s unutarnje strane i utičnice uz zidove prema vrsti prostorije (u kupaonici i kuhinji iznad radne ploče, ne ispod prozora); postojeće se ne duplira, a sve ulazi u troškovnik. Prekidači se sami spoje sa svjetlima svoje prostorije; u svojstvima prekidača kvačicama biraš koja svjetla pali, na tlocrtu se veza vidi kao isprekidani luk (elektro-nacrt), a u 3D-u klik ili E na prekidač pali i gasi sva spojena svjetla.
- **Grijanje i hlađenje** (kategorija u katalogu): pločasti i kupaonski radijatori, klima (unutarnja i vanjska jedinica), dizalica topline, bojler i peć na drva; podno grijanje uključuje se po prostoriji. Za svaku prostoriju računa se okvirna potrebna snaga grijanja (prema izolaciji kuće) i hlađenja te koliko daju postavljeni uređaji – s upozorenjem gdje nedostaje.
- **Godišnja potrošnja**: za kontinentalnu ili primorsku Hrvatsku – toplina za grijanje i toplu vodu (kWh), okvirni energetski razred (A+ … G), trošak godišnje i mjesečno za odabrano grijanje, usporedba plina, dizalice topline, drva, peleta, lož-ulja i struje, trošak klime ljeti i CO₂. Procjena, ne certifikat.
- **Vodovod i odvodnja** (kategorija u katalogu): vertikala odvoda (instalacijski kanal), podni slivnik, vodomjer s razdjelnikom, revizijsko okno. Na tlocrtu se crta trasa od svakog WC-a, tuša, kade, umivaonika, sudopera i perilica do najbliže vertikale (Ø110 / Ø50, s duljinom); upozorenje kad je WC dalje od 1 m ili kad je odvod predug za pad od 2 %. Okvirna cijena cijevi i priključaka u „Pregled i cijene”.
- **Razmaci**: odabranom namještaju na tlocrtu se vide udaljenosti (cm) do zidova i drugog namještaja na sve četiri strane; u svojstvima se upiše željeni razmak i objekt se pomakne točno toliko.
- **Provjera prolaza i otvaranja**: upozorenje (crveno područje i znak na tlocrtu, popis u „Pregled i cijene”) kad namještaj stoji ispred vrata, kad se ladice, ormari, hladnjak, perilice ili pećnica ne mogu otvoriti, kad krevet nema 60 cm ni s jedne strane te za prolaze uže od 60 cm.
- **Rasvjeta** (kategorija „Rasvjeta”): klasični luster s kristalima, LED prsten, viseće lampe (pojedinačne i niz od tri iznad stola), plafonjera, zidna, stolna, podna i lučna podna lampa. Sve svijetle u 3D-u i pale se/gase (E, klik, dvoklik). Stropna rasvjeta visi s pravog stropa etaže, zidna se sama prisloni uz zid, a stolna lampa stoji na stolu ili komodi ispod sebe.
- **Sudaranje**: namještaj ne ulazi u zidove ni u drugi namještaj – pri povlačenju klizi uz prepreku (stolice se smiju podvući pod stol, tepisi i terase leže ispod svega, lusteri vise iznad stola, stolna lampa smije na stol ili komodu, ali ne u kauč, a lučnoj lampi smeta samo baza). Sudaranje gleda i visinu: ogledalo smije iznad umivaonika, gornji element iznad radne ploče, slika iznad kauča, ali ne u visoki ormar. Zidni predmeti (slike, ogledala, police, zidne lampe, utičnice) ne prelaze preko prozora i vrata (zavjese smiju), ispred vrata i prolaza ostaje mjesta za otvaranje krila (namještaj se odmakne), na katu se ništa ne može staviti iznad otvora stubišta, a u potkrovlju visoki objekti sami odu od niskog kosog stropa. Kad objekt zapne između dvije prepreke, sam nađe najbliže slobodno mjesto; pri promjeni mjera ili okretanju odmakne se od zida. Kratka poruka na vrhu kaže zašto objekt ne može tamo gdje je povučen. Isključuje se u svojstvima objekta.
- **Balkoni**: ploča s ogradom (staklena, metalna ili zidana) uz vanjski zid. Dodaje se iz kataloga (sama se prisloni uz zid s vanjske strane) ili jednim klikom iz svojstava vanjskog zida / balkonskih vrata – ako zid nema balkonska vrata, dodaju se.
- **Terase**: kamene ploče, drveni pod ili vanjske pločice uz vanjski zid (ispred vrata), po želji s nadstrešnicom (crijep ili staklo) ili pergolom iste veličine – iz svojstava vanjskog zida ili iz kataloga (Vrt i terasa).
- **Kamini i dimnjaci**: klasični kameni kamin (ložište s drvima i vatrom, polica, ispust do stropa) i ugradbeni moderni kamin sa staklom; zidani dimnjak. Iznad kamina, peći na drva ili dimnjaka sam se gradi dimnjak kroz sve etaže iznad i kroz krov (s kapom i dimovodnim kapama).
- **Ljepši modeli**: kućanski aparati – hladnjak s namirnicama, staklenim policama, ladicama zamrzivača i svjetlom iznutra; štednjak s indukcijskim zonama, gumbima i pećnicom sa staklom, rešetkom i svjetlom; perilica posuđa s košarama, tanjurima, čašama i upravljačkom trakom; perilica rublja s kromiranim prstenom, staklom, bubnjem, ladicom za deterdžent, zaslonom i gumbom; presvlake kauča, fotelja, kreveta i ležaljki s teksturom tkanine; zidna klima sa zaobljenim kućištem, rešetkom, lamelom i zaslonom; poštanski sandučić s krovićem, otvorom, pločicom i bravicom; auto s lukovima blatobrana, staklima, felgama i svjetlima; sobna biljka u keramičkoj tegli s lišćem; živica od lisnatih grmova; pouf s porubom i gumbima; kuglasti i plinski roštilj; ugradbena kada s udubljenom posudom i slavinom; WC školjka tokarenog oblika s daskom i vodokotlićem (viseća s tipkom u zidu); ormar s cokl-letvom i vijencem; drveni namještaj (stolovi, stolice, komode, police, ormari, kreveti) u boji drva dobije teksturu godova.
- **Namještaj**: kauči, kutne garniture, kreveti i stolice imaju zaobljene presvlake, sjedeće i naslonske jastuke, ukrasne jastuke, tapecirano uzglavlje; stolovi okvir ispod ploče. Stubišta imaju nosače, gazišta s prepustom i ogradu sa stupićima i drvenim rukohvatom.

**3D**
- Zidovi s otvorima, fasada, podovi s teksturama (parket, laminat, pločice, kamen, beton, tepison), nebo, sjene.
- **Kvaliteta prikaza**: namještaj ima blago zaobljene bridove koji hvataju svjetlo; na računalu sjenčanje kutova i pregiba (ambient occlusion, sam se isključi na sporijoj grafici) i oštrije sjene; drveće i grmlje s lišćem (lisnata sjena), oluci i odvodne cijevi uz strehe kuće; susjedne kuće s okvirima prozora, klupčicama, škurama, vratima, olucima i dimnjakom, travnjak i livada s vlatima.
- Doba dana (položaj sunca), snimka prikaza kao slika.
- **Krov koji prati obris kuće** (i L, T, U tlocrte): dvostrešni, četverostrešni, jednostrešni ili ravni s atikom; nagib, prepust, boja pokrova i smjer sljemena. Zabati se sami zatvaraju zidom.
- **Slobodno kretanje izvana**: kotačić zumira prema mjestu ispod miša (ne u središte), a kad dođeš blizu, nosi te dalje naprijed; desni klik ili Shift + povlačenje pomiče pogled, W A S D (i strelice kad ništa nije odabrano) vode po cijeloj okolini, Shift brže.
- Odabir i povlačenje namještaja izravno u 3D-u.
- **Mjerenje u 3D-u** (ravnalo u alatnoj traci): klikni dvije točke na zidu, podu ili namještaju – izvana, u prvom ili trećem licu – i vidiš udaljenost, a kod kosih mjera i vodoravni razmak i visinu.
- **Otvaranje i paljenje**: vrata, prozori i balkonska vrata, ormari, ladice, hladnjak, perilice i pećnica otvaraju se, a lampe, TV i kamin pale. U šetnji tipka E ili klik (na mobitelu dodir), izvana dvoklik. Zatvorena vrata ne propuštaju, a u šetnji se ne prolazi ni kroz namještaj ni kroz ogradu balkona.
- Tri načina pogleda: **izvana** (orbit), **treće lice** (animirani lik hoda kućom, kamera ga prati i ne prolazi kroz zidove; povlačenje mišem okreće kameru, kotačić mijenja udaljenost) i **prvo lice**.
- **Fizika kretanja** (prvo i treće lice): ubrzanje i kočenje s inercijom, klizanje uz zidove i namještaj (bez propadanja pri trčanju), skok na razmak s gravitacijom i doskokom, čučanj na C, glatko penjanje stubama; u prvom licu lagano ljuljanje glave pri hodu, a lik u trećem licu skuplja noge u skoku i saginje se u čučnju.
- **Sjedenje i ležanje**: u šetnji (prvo i treće lice) E na stolicu, kauč, fotelju, klupu, tabure, pouf ili ljuljačku – sjedneš (na kauču na mjesto najbliže sebi), na krevet ili ležaljku – legneš i gledaš u strop; pogled iz te visine, lik u trećem licu sjedi ili leži. E ili bilo koja tipka za kretanje – ustaneš ispred sjedala (ili uz krevet).
- **Šetnja u prvom licu**: W A S D + miš, ili na mobitelu lijevi palac za hodanje i desni za gledanje; ne prolazi se kroz zidove, kroz vrata da. Položaj osobe vidi se uživo na tlocrtu. Brzi skok u prostoriju.
- Traka „Idi u” lista se kotačićem miša ili povlačenjem; nakon odabira prostorije odmah se hoda tipkama (W A S D, strelice lijevo/desno okreću pogled), bez dodatnog klika u prikaz.

**Zidovi prostorija**
- Unutarnja obrada: kazetirana unutarnja vrata s kvakom, rozetom i ključanicom, bijele lajsne uz pod (preskaču vrata i zidove s pločicama) i pervajzi oko vrata i prozora s podložnom letvicom ispod unutarnje klupčice.
- Svaka prostorija ima svoju boju zidova i oblogu: pločice (bijele, metro, sive 30×60, zelene), drvena obloga, cigla, dekorativni beton ili tapeta – do 1,2 / 1,5 / 2,1 m ili cijeli zid, iznad obloge boja. Obloge ulaze u troškovnik.

**Fasada i prozori**
- Fasada: žbuka u boji, kamen, fasadna opeka, drvena obloga ili vidljivi beton; donji dio prizemlja posebno (cokl, kamen, opeka, beton – 30 cm, 50 cm, 1 m ili cijelo prizemlje); zabati i potkrovlje u drvu, kamenu, opeci ili žbuci.
- Škure (grilje) i rolete na svakom prozoru i balkonskim vratima, u boji po izboru – u 3D-u se otvaraju i zatvaraju (E, klik, dvoklik). Prozori imaju vanjsku klupčicu s prepustom.
- **Boja stolarije** za cijelu kuću (bijela, krem, siva, antracit, crna, tamni orah, zlatni hrast, tamno zelena) i posebno za pojedini prozor ili vrata.
- Fasada je jednolika preko svih katova (međukatna ploča se ne vidi kao traka), a zabat je u ravnini zida.

**Parcela i okolina**
- **Kuća ili stan** (Svojstva → Vrsta objekta): stan je dio stambene zgrade u gradu – okolina se ne bira. Oko stana se sama gradi zgrada: susjedni stanovi uz bokove i straga, katovi ispod (u prizemlju ulaz i izlozi) i iznad, ravni krov s atikom, prozori s klupčicama i balkoni na pročelju, u fasadi koju odabereš. Bira se kat stana (prizemlje do 20. kata) i strana ulice; tlo i grad su toliko niže, pa se kroz prozore vidi ulica odozgo. Katovi iznad se izvana pokažu kad je uključen prikaz svih etaža. Stan nema parcelu, ogradu, vrt ni krov kuće, a na tlocrtu se ne crta parcela. Predložak „Stan s dvije sobe” je odmah stan na 3. katu.
- Kuća stoji na parceli (automatski oko kuće ili zadane širine i dubine) s ograđenim travnjakom: drvena, metalna, žičana ograda, živica ili zid, s ulazom i prilazom do ulaznih vrata.
- **Okućnica se uredi sama** (uključuje se u svojstvima parcele): gredice s malčem i kamenim rubnikom uz pročelje i prednji dio bokova kuće – veći grmovi uz zid, ispred niže grmlje i cvijeće u skupinama boja, tuje na krajevima – koje zaobilaze ulazna vrata, prilaz, stazu i objekte postavljene na parcelu; popločena terasa iza kuće (ne dodaje se ako je terasa već postavljena iz kataloga ili je teren nagnut).
- Ispred je ulica s pločnicima, rubnjacima, uličnom rasvjetom i drvoredom.
- Okolina po izboru: **susjedstvo** (susjedne kuće sa svojim vrtovima), **selo** (polja, rijetke kuće, puno drveća) ili **grad** (stambene zgrade); u daljini brežuljci.
- Susjedne kuće (i zgrade u gradu) mogu se isključiti – ostaju ulica, polja i drveće.
- **Krajolik**: brežuljci do ~900 m s poljima i šumama, livada oko kuće s travom i poljskim cvijećem, oblaci na nebu (u sumrak topliji, noću nestaju), izmaglica prema horizontu; tlo bez vidljivog ponavljanja uzorka.
- **Dvorište**: pokošeni travnjak s pravim kratkim vlatima (ne ispod kuće, staza, prilaza i predmeta), gredica s trajnicama i cvijećem uz stražnju i bočne ograde; ljepše cvjetne gredice (drveni obrub, lisnate trajnice), vrtna kućica (obloga od dasaka, vrata, prozor, zabati, temelj), ležaljka (drveni okvir, kotačići, madrac, jastuk) i nadstrešnica za auto (grede, rogovi, krovne ploče, oluk).
- **Gradska okolina:** stambene zgrade triju tipova (klasične s krovom na dvije vode – zabati, strehe s olucima, krovni prozori, dimnjaci – i vijencima, moderne s balkonima i staklenim ogradama, neboderi), pravi prozori s okvirima, klupčicama i noćnim svjetlom, prizemlje s izlozima, ulazima i tendama, ravni krovovi s atikom i strojarnicom, popločeni grad sa zelenim pojasom i parkiralištem; pješački prijelazi i klupe uz drvored. Noću svijetle izlozi (sa svjetlom na pločniku), prozori u tri nijanse (toplo, hladno bijelo, prigušeno), krugovi svjetla ispod uličnih svjetiljki i crvena signalna svjetla na neboderima.
- **Susjedstvo:** susjedne kuće imaju uređena dvorišta – pokošeni travnjak, popločeni prilaz i stazu do ulaznih vrata, garažu sa sekcijskim vratima ili nadstrešnicu za auto, ponegdje krilo kuće (L-tlocrt), terasu iza kuće (drvo ili ploče) s pergolom i vrtnom garniturom, bazen ili vrtno spremište, grmlje u gredici uz pročelje; prema ulici živica, drvena ili metalna ograda s otvorima za prilaz i stazu. Ulazna vrata susjeda uvijek gledaju na ulicu.
- **Seoska okolina:** seoska cesta bez rubnjaka i pločnika (bankine od tucanika, rubne crte, rjeđa rasvjeta); svaka kuća je imanje – makadamsko dvorište i prilaz, drvena štala/sjenik na kamenom podnožju s velikim vratima i otvorom sjenika, drvarnica sa složenim cjepanicama, povrtnjak u gredicama, voćnjak, plast sijena i ograda od letvica prema cesti; vinogradi na špaliru, polja na odmaku od kuća i bijela kapelica sa zvonikom uz cestu.
- Na tlocrtu se vidi rub parcele, ulica i površina parcele.
- **Teren s nagibom** (0–25 %, pada prema ulici, od ulice, lijevo ili desno): okolina, ulica, ograda i susjedi prate nagib, kuća stoji na ravnoj zaravni 1,5 m oko zidova s potpornim zidom prema višem i zidom zaravni prema nižem terenu; nagib se vidi i u presjeku.

**Sunce, pogled i krov**
- **Lokacija i sunce** (Svojstva → Adresa i sunce): upiši adresu (OpenStreetMap) ili uzmi trenutnu lokaciju, odredi gdje je sjever na tlocrtu (strelica u kutu tlocrta). Sunce u 3D-u tada ima stvarni položaj za to mjesto, datum i sat (NOAA, ljetno vrijeme): u panelu sunca bira se sat i datum (Zima, Proljeće, Ljeto, Jesen, Danas), vide se izlazak, zalazak, duljina dana te visina i strana sunca, a gumb ▶ pusti cijeli dan od izlaska do zalaska da se vidi kako se sjene pomiču.
- **Osunčanost prostorija** (Pregled): za svaku prostoriju sati izravnog sunca kroz prozore i balkonska vrata 21. prosinca, 21. lipnja i danas, strane svijeta prozora (S, SI, I, JI, J, JZ, Z, SZ) i razdoblje kad sunce ulazi; bez upisane adrese okvirno za Zagreb. Računa se iz 3D scene, pa sunce zaklanjaju strehe krova, susjedne kuće i zgrade, drveće i visoki objekti u dvorištu (gleda se donji i gornji dio svakog prozora). Prekidačem „Na tlocrtu” (Zima / Ljeto / Danas) prostorije se oboje od plave (sjenovito) do žute (sunčano), sa satima sunca uz naziv. U PDF-u je zaseban list „Osunčanost” (tlocrt obojen po satima sunca 21. prosinca s legendom) i tablica sati po prostorijama za 21. 12., 20. 3. i 21. 6.
- **Sunce na parceli** (3D → panel sunca → Sunce na parceli: Zima / Proljeće / Ljeto): tlo parcele oboji se prema tome koliki dio dana je na suncu – od plave (sjena cijeli dan) do narančaste (sunce cijeli dan) – uz sjene kuće i krova, susjednih zgrada, drveća i visokih objekata. Računa se postupno, red po red, i sam se preračuna nakon izmjene projekta. Pomaže odabrati mjesto za terasu, vrt, bazen ili sjenu ljeti.
- **Pogled izvana bez smetnji**: sve što stoji između kamere i kuće (susjedne zgrade, drveće, visoke biljke i objekti u dvorištu) privremeno nestane; kamera se ne može provući kroz susjednu zgradu nego se zaustavi ispred nje; zid kojem se kamera približi postane proziran pa se vidi unutra.
- **Krov**: zidani dimnjak na krovu i bez kamina (može se isključiti), oluci uz strehe s odvodnim cijevima uz uglove zidova (koljeno od oluka do zida, obujmice).

**Noć**
- Doba dana ide od 0 do 24 h: noću je nebo tamno sa zvijezdama i mjesecom, svijetle lampe i lusteri, prozori kuće, susjeda i ulična rasvjeta.

**Pregled i cijene**
- Neto površina (po licima zidova) i bruto tlocrtna površina, popis prostorija.
- Okvirni troškovnik: podovi po materijalu, bojanje zidova (m² i litre), namještaj.
- **Izvoz u PDF za ispis** (A4/A3): naslovnica s 3D prikazom i ključnim površinama, tlocrt svake etaže u mjerilu (automatski ili 1:50/1:100/1:200) s kotama, grafičkim mjerilom i natpisnim poljem, popis prostorija i okvirni troškovnik. Prečac Ctrl+P.
- **Elektroinstalacije u PDF-u**: za svaku etažu s instalacijama poseban list elektro-nacrta (samo svjetla, prekidači, utičnice i ostale instalacije, bez namještaja i kota) s vezama prekidač → svjetlo i legendom s brojem komada, te tablica elemenata po prostorijama s okvirnim cijenama.
- **Popis za kupnju po trgovinama** (cijela kuća): isti proizvodi zbrojeni u količine, zbroj po trgovini i ukupno, poveznica na svaki proizvod; preuzimanje kao CSV i kao list u PDF-u.
- Izvoz: tlocrt kao PNG s natpisnim poljem, troškovnik kao CSV (Excel), projekt kao datoteka.

## Sučelje

- **Početna**: gornja traka (Otvori datoteku, Instaliraj kao aplikaciju kad preglednik to nudi, Novi projekt), uvod s animiranim nacrtom i brzim radnjama (novi projekt, učitaj nacrt, predlošci), kratki vodič u tri koraka, projekti s **pretragom** (ne ovisi o velikim slovima ni kvačicama), **poretkom** (zadnje uređeni, naziv, površina) i praznim stanjima, te predlošci.
- Kartice projekata imaju izbornik s ikonama (otvori, preimenuj, kopija, spremi kao datoteku, obriši); novi projekti dobivaju jedinstven naziv (Moj dom, Moj dom 2…).
- **Uređivač**: zaglavlje s nazivom i stanjem spremanja (ikona oblačića; crveno kad nema mjesta), prebacivanje Tlocrt / Oboje / 3D, etaže, poništi/ponovi; desni panel s karticama Katalog, Svojstva i Pregled.
- **Jednostavni bočni izbornici**: lijeva traka alata ima natpis ispod svake ikone (Odaberi, Soba, Zid, Vrata, Prozor, Balkonska vrata, Prolaz, Mjeri, Bilješka, Presjek) složen u skupine Crtaj / Dodaj / Alati, a puni opis i prečac u oblačiću. Kad ništa nije odabrano, Svojstva pokazuju postavke cijele kuće ili stana u sklopivim skupinama s jednim retkom objašnjenja: Zidovi i krov, Izgled kuće izvana, Parcela i okolina (kod stana Zgrada i kat), Adresa i sunce, Struja, Nacrt u pozadini i Prečaci s tipkovnice. Sve je zatvoreno dok ne otvoriš što trebaš.
- **Prilagodljivo**: računalo, tablet i mobitel bez vodoravnog pomicanja; na užim ekranima donja traka otvara panele kao listove, „Ponovi” je u izborniku, predlošci su popis.
- Fontovi (Archivo, Archivo Narrow, OFL) su u aplikaciji (`assets/fonts`), pa sučelje izgleda isto i bez interneta. Zajednički tokeni za razmake, radijuse i sjene u `lib/app/theme.dart`.
- Može se instalirati kao aplikacija (PWA): ikona na radnoj površini, otvara se u vlastitom prozoru.

## Prečaci

| Tipka | Radnja |
|---|---|
| V / W / R | Odabir / zidovi / prostorija |
| D / P / M | Vrata / prozor / mjerenje |
| N / S | Bilješka / presjek kuće |
| brojke + Enter | Točna duljina zida dok crtaš |
| Ctrl+Z / Ctrl+Y | Poništi / ponovi |
| Ctrl+P | Izvoz u PDF |
| Ctrl+C / Ctrl+X / Ctrl+V | Kopiraj / izreži / zalijepi namještaj ili cijelu prostoriju (i na drugu etažu) |
| Delete | Obriši odabrano |
| R / Shift+R | Okreni namještaj ±90° |
| Ctrl+D | Dupliciraj namještaj |
| strelice (Shift) | Pomakni namještaj 1 cm (10 cm) |
| + / − / 0 | Zoom / cijeli tlocrt |
| Esc | Prekini alat |

## Razvoj

Potrebno: Flutter SDK (stable) i Chrome.

```bash
git clone https://github.com/damjanovluka-ui/planstratiq-app
cd planstratiq-app
flutter create . --platforms web --project-name planstratiq   # samo prvi put; NE prepisuj web/index.html
flutter pub get
flutter run -d chrome
```

Svaki push na `main` automatski se gradi i objavljuje na GitHub Pages (`.github/workflows/deploy.yml`). Gotova aplikacija sprema se i na granu `web-build` (za automatske provjere u pregledniku).

## Arhitektura

```
Flutter Web (Dart)                                        Three.js (web/planstratiq3d.js)
┌──────────────────────────────────────────────┐          ┌──────────────────────────────────┐
│ HomePage – projekti, predlošci               │          │ Engine                           │
│ EditorPage                                   │  JSON    │  zidovi s otvorima, fasada       │
│   PlanEditor + PlanPainter (2D nacrt)        │ ───────► │  podovi s teksturama, krov       │
│   Viewer3D (HtmlElementView) ────────────────┼─ setPlan │  proceduralni namještaj / GLB    │
│   Katalog / Svojstva / Pregled i cijene      │ ◄─────── │  orbit + odabir/povlačenje       │
│ PlanController – stanje, povijest, topologija│  događaji│  šetnja (PointerLock, dodir)     │
│ ProjectStore – localStorage                  │ select,  │  nebo, sunce, sjene, snimka      │
│ Plan – čvorovi, zidovi, otvori, prostorije,  │ move,    │  sličice kataloga                │
│        namještaj, slika nacrta               │ pose     └──────────────────────────────────┘
└──────────────────────────────────────────────┘
```

- **Model** (`lib/models/plan.dart`): zidovi dijele čvorove, pa pomicanje zida pomiče i spojene zidove. Mjere su u metrima.
- **Topologija** (`lib/models/topology.dart`): prostorije su lica planarnog grafa zidova; prepoznaju se nakon svake promjene, a postojeće zadržavaju naziv i pod. Neto/bruto površina računa se pomakom poligona za pola debljine zida.
- **3D** komunicira s Dartom preko `dart:js_interop` (`lib/viewer/engine_bridge.dart`).

```
lib/
  app/theme.dart                 paleta, tipografija (Archivo, Archivo Narrow)
  models/                        plan, katalog, materijali, topologija, predlošci, geometrija
  state/                         PlanController, ProjectStore
  editor/                        PlanEditor, PlanPainter (nacrt + simboli), izvoz PNG
  viewer/                        Viewer3D, most prema engineu, sličice
  ui/                            početni ekran, uređivač, paneli, zajedničke komponente
web/
  index.html, planstratiq3d.js
```

## Plan razvoja

1. **Bolje prepoznavanje nacrta**: kosi zidovi, ispravljanje perspektive fotografija, izbor stranice PDF-a, prepoznavanje naziva prostorija (OCR).
2. **Veći katalog trgovaca**: puni asortiman i 3D modeli traže partnerski/affiliate feed (naziv, šifra, mjere, cijena, link, GLB model); aplikacija je spremna (`retailer`, `productUrl`, `price`, `modelUrl`).
3. **Korisnički računi** i projekti u oblaku (npr. Supabase/Firebase).
4. Složeniji krovovi (mansardni, krovne kućice s ravnim krovom), teren s više nagiba.
5. Specifikacija stolarije i instalacija u PDF-u; WebXR za VR šetnju.

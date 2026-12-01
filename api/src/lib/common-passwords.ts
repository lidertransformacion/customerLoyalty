/**
 * Passwords everybody tries first. A local list: nothing is sent anywhere to check a password.
 * Only entries of eight characters or more matter (shorter ones fail the length rule first);
 * the comparison ignores case, accents and surrounding spaces. Extend freely.
 */
const LIST = `
12345678 123456789 1234567890 12345678910 123456789a 1234567a 123123123 1234567891
0123456789 9876543210 987654321 87654321 11111111 111111111 1111111111 00000000 000000000
0000000000 22222222 33333333 44444444 55555555 66666666 77777777 88888888 99999999
12341234 11223344 1122334455 12344321 123454321 1q2w3e4r 1q2w3e4r5t 1qaz2wsx 1qazxsw2
q1w2e3r4 qwertyui qwertyuiop qwerty123 qwerty12 qwerty1234 qwertyqwerty asdfghjk asdfghjkl
asdfasdf zxcvbnm1 zxcvbnm123 qazwsxedc qazwsx123 abcd1234 abcdefgh abcdefghi abc12345
abc123456 a1b2c3d4 a12345678 a123456789 aa123456 aaaaaaaa abcabcabc 1234abcd 123qweasd
password password1 password12 password123 password1234 passw0rd p@ssw0rd p@ssword pass1234
pass12345 password! password01 mypassword password2 letmein123 letmein1 welcome1 welcome123
welcome12 admin123 admin1234 administrator admin12345 adminadmin root1234 master123
superman batman123 superman1 iloveyou iloveyou1 iloveyou12 iloveyou123 ilovegod loveyou1
sunshine sunshine1 princess princess1 football football1 baseball baseball1 basketball
michael1 michelle jennifer jordan23 liverpool liverpool1 chelsea1 arsenal1 barcelona
barcelona1 realmadrid madrid123 starwars starwars1 pokemon1 pokemon123 dragon123 monkey123
shadow123 master12 trustno1 whatever whatever1 computer computer1 internet internet1
samsung1 samsung123 google123 facebook facebook1 instagram whatsapp android1 iphone123
changeme changeme1 changeme123 secret123 secreto1 test1234 testtest test12345 testing123
contraseña contrasena contrasena1 contraseña1 contrasena123 contraseña123 clave123 clave1234
miclave123 miclave1 micontraseña micontrasena claveclave clave12345 lacontraseña
teamo123 teamo1234 tequiero tequiero1 tequieromucho teamomucho tequiero123 teamomiamor
miamor123 mivida123 amoramor amorcito corazon1 corazon123 corazoncito hermosa1 preciosa
princesa princesa1 mariposa mariposa1 estrella estrella1 chocolate chocolate1 gatitos1
bonita123 bebe1234 familia1 familia123 mifamilia mishijos diosmio1 diosesamor jesucristo
jesus123 jesus1234 cristo123 bendicion alejandro alejandra sebastian santiago santiago1
valentina daniela1 carolina carolina1 fernando fernanda catalina camila123 andrea123
andres123 carlos123 juancarlos juanpablo juandavid juanjose luisfernando mariajose
mariapaula mariana1 isabella natalia1 gabriela nicolas1 nicolas123 cristian cristian1
colombia colombia1 colombia123 colombia2024 colombia2025 colombia2026 colombia10 bogota123
bogota2024 bogota2025 bogota2026 medellin medellin1 medellin123 barranquilla cartagena
cartagena1 calicali pereira1 manizales bucaramanga millonarios millonarios1 santafe1
nacional1 atleticonacional america1 americadecali juniorjunior
libertario libertario1 libertario123 libertariocoffee libertariocafe brujula1 brujula123
brujula2026 cerezas123 cafecafe cafe1234 cafe12345 cafecito cafecito1 cappuccino capuchino
espresso1 cafeteria barista1 barista123
hola1234 hola12345 hola123456 holahola holamundo holacomoestas buenosdias buenas123
qwerasdf asdf1234 asdfqwer zaq12wsx zaq1zaq1 poiuytre mnbvcxz1 lkjhgfds 147258369 159753456
159357456 741852963 789456123 963852741 123456123 123321123 12121212 13131313 10101010
20202020 20242024 20252025 20262026 01012000 01011990 31121999 12345abc 12345qwe 123456ab
123456aa 1234qwer 12qwaszx 1a2b3c4d 123abc456 abc123abc 1234567q 1234567z a1234567 z1234567
q1234567 987654321a 123456789q 123456789z 1234567890a
`;

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
}

const COMMON = new Set(LIST.split(/\s+/).filter(Boolean).map(fold));

export function isCommonPassword(password: string): boolean {
  return COMMON.has(fold(password));
}

export const COMMON_PASSWORD_COUNT = COMMON.size;

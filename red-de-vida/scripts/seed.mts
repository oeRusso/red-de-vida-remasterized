/*
 * Idempotente: solo inserta lo que falta, nunca modifica documentos existentes.
 *   npm run db:seed              → premios, instituciones, cuentas demo y población ficticia en MONGO_URI_DEV
 *   npm run db:seed -- --prod    → solo los premios, en MONGO_URI_PROD
 *   npm run db:seed -- --prod --demo
 *                                → todo lo anterior en MONGO_URI_PROD (instancia demo del VPS).
 *                                  La clave del admin sale de SEED_ADMIN_PASSWORD: la del
 *                                  README es pública y no puede abrir el panel en internet.
 */
import mongoose from "mongoose";
import { INSTITUTION_DIRECTORY } from "../src/domain/institution-directory";
import { MEDALS } from "../src/domain/rules";
import { mongoUri } from "../src/server/db";
import { addStarterHistory, syncDemoPopulation } from "../src/server/demo-population";
import { Award, Institution, User } from "../src/server/models";

const production = process.argv.includes("--prod");
const demo = !production || process.argv.includes("--demo");
const adminPassword = production ? process.env.SEED_ADMIN_PASSWORD : "Admin1234";
if (demo && !adminPassword) throw new Error("Falta la variable de entorno SEED_ADMIN_PASSWORD");
await mongoose.connect(mongoUri(production ? "production" : "development"), { autoIndex: !production });

for (const medal of MEDALS) {
  await Award.updateOne({ level: medal.level }, { $setOnInsert: medal }, { upsert: true });
}
console.log(`Premios: ${await Award.countDocuments()}`);

if (demo) {
  for (const [index, entry] of INSTITUTION_DIRECTORY.entries()) {
    await Institution.updateOne(
      { name: entry.name },
      {
        $setOnInsert: {
          name: entry.name,
          institutionType: entry.type,
          address: entry.address,
          email: `institucion${index + 1}@reddevida.test`,
          operatingHours: {
            mondayToFriday: { open: "08:00", close: "16:00" },
            saturday: { open: "08:00", close: "12:00" },
          },
          dailyDonorCapacity: 16,
        },
      },
      { upsert: true },
    );
  }
  console.log(`Instituciones: ${await Institution.countDocuments()}`);

  const demoAccounts = [
    { firstName: "Demo", lastName: "Donante", email: "demo@reddevida.test", password: "Demo1234" },
    { firstName: "Admin", lastName: "Red", email: "admin@reddevida.test", password: adminPassword },
  ];
  for (const account of demoAccounts) {
    if (await User.exists({ email: account.email })) continue;
    await User.create({ ...account, birthday: new Date("1990-05-15"), gender: "Female", bloodType: "O+" });
  }
  // La cuenta donante compartida también muestra puntos y medallas.
  const sharedDemo = await User.findOne({ email: "demo@reddevida.test" }).lean();
  if (sharedDemo && sharedDemo.donations.length === 0) await addStarterHistory(sharedDemo);

  // Población ficticia con un año de historia y citas próximas. La app la mantiene al día.
  const population = await syncDemoPopulation();
  console.log(
    `Población demo: ${population.donorsCreated} donantes nuevos, ${population.appointments} citas y ${population.donations} donaciones agregadas.`,
  );

  const admin = await User.findOne({ email: "admin@reddevida.test" }).lean();
  console.log(`Cuentas demo listas. Agrega a ${production ? ".env" : ".env.local"}:\nADMIN_USER_IDS=${admin?._id}`);
}

await mongoose.disconnect();

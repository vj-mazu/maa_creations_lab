import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

// Adds no business data. Only on an empty database, creates the first login.
async function main() {
  if ((await prisma.user.count()) > 0) return;
  await prisma.user.create({
    data: {
      name: "Admin",
      email: "admin@sreemaa.com",
      passwordHash: await bcrypt.hash("admin123", 10),
      role: Role.ADMIN,
      isActive: true,
      mustChangePassword: true, // forced to choose their own password at first login
    },
  });
  console.log("First login created: admin@sreemaa.com / admin123 (you must change the password at first login)");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

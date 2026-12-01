// Runs in every test worker before the test file is loaded.
// Stores are in Bogotá; a business date must not depend on the machine that runs the tests.
process.env.TZ = "America/Bogota";

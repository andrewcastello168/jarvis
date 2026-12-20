// Only reviewed public labels belong in autocomplete. Free text stays on the profile.
const backgrounds = [
  ['Software Engineer', 'SWE', 'Software Developer', 'Software Engineering', 'Soft Eng'],
  ['Backend Developer', 'Backend Engineer', 'Back-end Developer'],
  ['Frontend Developer', 'Frontend Engineer', 'Front-end Developer'],
  ['Full Stack Developer', 'Fullstack Engineer'],
  ['Network Engineer', 'IT Network Engineer'],
  ['IT Director', 'Information Technology Director'],
  ['DevOps Engineer', 'Site Reliability Engineer', 'SRE'],
  ['Security Analyst', 'Cybersecurity Analyst'],
  ['Data Analyst', 'Business Intelligence Analyst', 'BI Analyst'],
  ['Data Scientist', 'Data Science'],
  ['Product Manager', 'PM'],
  ['Product Designer', 'UX Designer', 'UI Designer'],
  ['Digital Marketing', 'Digital Marketer'],
  ['Business Owner', 'Entrepreneur', 'Founder'],
  ['Accountant', 'Accounting'],
  ['Financial Analyst', 'Finance'],
  ['Photographer', 'Photography'],
  ['Teacher', 'Educator'],
  ['Doctor', 'Physician'],
  ['Nurse', 'Nursing'],
  ['Computer Science', 'CS', 'Computer Sciences', 'Ilmu Komputer'],
  ['Information Technology', 'IT', 'Teknologi Informasi'],
  ['Electrical Engineering', 'EE'],
  ['Mechanical Engineering', 'ME'],
  ['Business Administration', 'MBA', 'BBA'],
  ['Economics', 'Econ'],
  ['Graphic Design', 'Visual Communication Design'],
  ['Architecture', 'Arsitektur'],
  ['Psychology', 'Psych'],
  ['Medicine', 'Medical Studies'],
];

exports.up = async db => {
  await db.schema.alterTable('jarvis_profiles', table => {
    table.boolean('timezone_auto').notNullable().defaultTo(true);
    table.string('occupation_status', 20).nullable();
    table.check("occupation_status in ('working','student','self_employed','seeking','other')", [], "jarvis_background_status");
  });
  await db.schema.createTable('jarvis_backgrounds', table => {
    table.string('name', 120).primary();
    table.specificType('aliases', 'text[]').notNullable().defaultTo('{}');
  });
  await db('jarvis_backgrounds').insert(backgrounds.map(([name, ...aliases]) => ({ name, aliases })));
};

exports.down = async db => {
  await db.schema.dropTable('jarvis_backgrounds');
  await db.schema.alterTable('jarvis_profiles', table => table.dropColumns('occupation_status', 'timezone_auto'));
};

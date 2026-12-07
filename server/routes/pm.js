import { Router } from 'express';
import { query, get, all } from '../db/database.js';
import { authMiddleware } from '../auth/index.js';
import crypto from 'crypto';

export const pmRoutes = Router();
pmRoutes.use(authMiddleware);

// ============ Projects ============

// GET /api/pm/projects - list with filters, search, sort, pagination
pmRoutes.get('/projects', async (req, res) => {
  try {
    const {
      search, customer, manager, assignee, fulfillment_status,
      delegation_type, product_category, sort_by, sort_order,
      page = 1, page_size = 50
    } = req.query;

    const conditions = [];
    const params = [];
    let paramIdx = 1;

    if (search) {
      conditions.push(`(project_name ILIKE $${paramIdx} OR po_no ILIKE $${paramIdx} OR task_no ILIKE $${paramIdx} OR customer ILIKE $${paramIdx})`);
      params.push(`%${search}%`);
      paramIdx++;
    }
    if (customer) {
      conditions.push(`customer = $${paramIdx}`);
      params.push(customer);
      paramIdx++;
    }
    if (manager) {
      conditions.push(`manager = $${paramIdx}`);
      params.push(manager);
      paramIdx++;
    }
    if (assignee) {
      conditions.push(`assignee = $${paramIdx}`);
      params.push(assignee);
      paramIdx++;
    }
    if (fulfillment_status) {
      conditions.push(`fulfillment_status = $${paramIdx}`);
      params.push(fulfillment_status);
      paramIdx++;
    }
    if (delegation_type) {
      conditions.push(`delegation_type = $${paramIdx}`);
      params.push(delegation_type);
      paramIdx++;
    }
    if (product_category) {
      conditions.push(`product_category = $${paramIdx}`);
      params.push(product_category);
      paramIdx++;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const allowedSorts = ['seq_no', 'customer', 'completion_pct', 'entry_date', 'end_date', 'created_at', 'updated_at', 'manager', 'fulfillment_status'];
    const sortCol = allowedSorts.includes(sort_by) ? sort_by : 'seq_no';
    const sortDir = sort_order === 'desc' ? 'DESC' : 'ASC';

    const offset = (parseInt(page) - 1) * parseInt(page_size);

    const countResult = await get(`SELECT COUNT(*) as total FROM pm_projects ${where}`, params);
    const total = parseInt(countResult.total);

    const rows = await all(
      `SELECT * FROM pm_projects ${where} ORDER BY ${sortCol} ${sortDir} NULLS LAST LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`,
      [...params, parseInt(page_size), offset]
    );

    res.json({ projects: rows, total, page: parseInt(page), page_size: parseInt(page_size) });
  } catch (err) {
    console.error('Get projects error:', err);
    res.status(500).json({ error: 'Failed to get projects' });
  }
});

// GET /api/pm/projects/:id
pmRoutes.get('/projects/:id', async (req, res) => {
  try {
    const row = await get('SELECT * FROM pm_projects WHERE id = $1', [req.params.id]);
    if (!row) return res.status(404).json({ error: 'Project not found' });
    res.json(row);
  } catch (err) {
    console.error('Get project error:', err);
    res.status(500).json({ error: 'Failed to get project' });
  }
});

// POST /api/pm/projects
pmRoutes.post('/projects', async (req, res) => {
  try {
    const id = crypto.randomUUID();
    const b = req.body;
    await query(`
      INSERT INTO pm_projects (id, seq_no, customer, task_no, po_no, work_order, project_name,
        huawei_system, delegation_type, delegation_content, completed_person_days, completion_pct,
        delivery_progress, product_category, manager, assignee, entry_date, start_date, end_date,
        po_issue_date, entry_filing, start_report, start_report_date, progress_report,
        progress_report_last_date, progress_report_last_time, quality_check, qc_report,
        handover_training, completion_report, completion_report_date, customer_satisfaction,
        eisdp_compliance, fulfillment_status, planned_acceptance_month, doc_collection_progress,
        ps_acceptance_progress, report_signer, customer_contact, onsite_acceptance_progress, notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41)
    `, [
      id, b.seq_no, b.customer, b.task_no, b.po_no, b.work_order, b.project_name,
      b.huawei_system, b.delegation_type, b.delegation_content, b.completed_person_days, b.completion_pct,
      b.delivery_progress, b.product_category, b.manager, b.assignee, b.entry_date, b.start_date, b.end_date,
      b.po_issue_date, b.entry_filing, b.start_report, b.start_report_date, b.progress_report,
      b.progress_report_last_date, b.progress_report_last_time, b.quality_check, b.qc_report,
      b.handover_training, b.completion_report, b.completion_report_date, b.customer_satisfaction,
      b.eisdp_compliance, b.fulfillment_status || '进行中', b.planned_acceptance_month, b.doc_collection_progress,
      b.ps_acceptance_progress, b.report_signer, b.customer_contact, b.onsite_acceptance_progress, b.notes
    ]);
    const row = await get('SELECT * FROM pm_projects WHERE id = $1', [id]);
    res.status(201).json(row);
  } catch (err) {
    console.error('Create project error:', err);
    res.status(500).json({ error: 'Failed to create project' });
  }
});

// PUT /api/pm/projects/:id
pmRoutes.put('/projects/:id', async (req, res) => {
  try {
    const existing = await get('SELECT id FROM pm_projects WHERE id = $1', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Project not found' });

    const fields = [
      'seq_no', 'customer', 'task_no', 'po_no', 'work_order', 'project_name',
      'huawei_system', 'delegation_type', 'delegation_content', 'completed_person_days',
      'completion_pct', 'delivery_progress', 'product_category', 'manager', 'assignee',
      'entry_date', 'start_date', 'end_date', 'po_issue_date', 'entry_filing',
      'start_report', 'start_report_date', 'progress_report', 'progress_report_last_date',
      'progress_report_last_time', 'quality_check', 'qc_report', 'handover_training',
      'completion_report', 'completion_report_date', 'customer_satisfaction',
      'eisdp_compliance', 'fulfillment_status', 'planned_acceptance_month',
      'doc_collection_progress', 'ps_acceptance_progress', 'report_signer',
      'customer_contact', 'onsite_acceptance_progress', 'notes'
    ];

    const updates = [];
    const values = [];
    let paramIdx = 1;

    for (const field of fields) {
      if (req.body[field] !== undefined) {
        updates.push(`${field} = $${paramIdx}`);
        values.push(req.body[field]);
        paramIdx++;
      }
    }

    if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });

    updates.push(`updated_at = NOW()`);
    values.push(req.params.id);

    await query(`UPDATE pm_projects SET ${updates.join(', ')} WHERE id = $${paramIdx}`, values);
    const row = await get('SELECT * FROM pm_projects WHERE id = $1', [req.params.id]);
    res.json(row);
  } catch (err) {
    console.error('Update project error:', err);
    res.status(500).json({ error: 'Failed to update project' });
  }
});

// DELETE /api/pm/projects/:id
pmRoutes.delete('/projects/:id', async (req, res) => {
  try {
    await query('DELETE FROM pm_projects WHERE id = $1', [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    console.error('Delete project error:', err);
    res.status(500).json({ error: 'Failed to delete project' });
  }
});

// ============ Work Orders ============

// GET /api/pm/work-orders
pmRoutes.get('/work-orders', async (req, res) => {
  try {
    const { search, office, fulfillment_status, assignee, page = 1, page_size = 50 } = req.query;
    const conditions = [];
    const params = [];
    let paramIdx = 1;

    if (search) {
      conditions.push(`(work_order_no ILIKE $${paramIdx} OR customer ILIKE $${paramIdx})`);
      params.push(`%${search}%`);
      paramIdx++;
    }
    if (office) { conditions.push(`office = $${paramIdx}`); params.push(office); paramIdx++; }
    if (fulfillment_status) { conditions.push(`fulfillment_status = $${paramIdx}`); params.push(fulfillment_status); paramIdx++; }
    if (assignee) { conditions.push(`assignee = $${paramIdx}`); params.push(assignee); paramIdx++; }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (parseInt(page) - 1) * parseInt(page_size);

    const countResult = await get(`SELECT COUNT(*) as total FROM pm_work_orders ${where}`, params);
    const rows = await all(
      `SELECT * FROM pm_work_orders ${where} ORDER BY seq_no ASC NULLS LAST LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`,
      [...params, parseInt(page_size), offset]
    );

    res.json({ work_orders: rows, total: parseInt(countResult.total), page: parseInt(page), page_size: parseInt(page_size) });
  } catch (err) {
    console.error('Get work orders error:', err);
    res.status(500).json({ error: 'Failed to get work orders' });
  }
});

// POST /api/pm/work-orders
pmRoutes.post('/work-orders', async (req, res) => {
  try {
    const id = crypto.randomUUID();
    const b = req.body;
    await query(`
      INSERT INTO pm_work_orders (id, seq_no, office, customer, work_order_no, order_type, assignee, fulfillment_status, start_date, end_date, notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    `, [id, b.seq_no, b.office, b.customer, b.work_order_no, b.order_type, b.assignee, b.fulfillment_status || '进行中', b.start_date, b.end_date, b.notes]);
    const row = await get('SELECT * FROM pm_work_orders WHERE id = $1', [id]);
    res.status(201).json(row);
  } catch (err) {
    console.error('Create work order error:', err);
    res.status(500).json({ error: 'Failed to create work order' });
  }
});

// PUT /api/pm/work-orders/:id
pmRoutes.put('/work-orders/:id', async (req, res) => {
  try {
    const fields = ['seq_no', 'office', 'customer', 'work_order_no', 'order_type', 'assignee', 'fulfillment_status', 'start_date', 'end_date', 'notes'];
    const updates = [];
    const values = [];
    let paramIdx = 1;
    for (const field of fields) {
      if (req.body[field] !== undefined) {
        updates.push(`${field} = $${paramIdx}`);
        values.push(req.body[field]);
        paramIdx++;
      }
    }
    if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });
    updates.push(`updated_at = NOW()`);
    values.push(req.params.id);
    await query(`UPDATE pm_work_orders SET ${updates.join(', ')} WHERE id = $${paramIdx}`, values);
    const row = await get('SELECT * FROM pm_work_orders WHERE id = $1', [req.params.id]);
    res.json(row);
  } catch (err) {
    console.error('Update work order error:', err);
    res.status(500).json({ error: 'Failed to update work order' });
  }
});

// DELETE /api/pm/work-orders/:id
pmRoutes.delete('/work-orders/:id', async (req, res) => {
  try {
    await query('DELETE FROM pm_work_orders WHERE id = $1', [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    console.error('Delete work order error:', err);
    res.status(500).json({ error: 'Failed to delete work order' });
  }
});

// ============ Dashboard ============

// GET /api/pm/dashboard
pmRoutes.get('/dashboard', async (req, res) => {
  try {
    const totalProjects = await get('SELECT COUNT(*) as count FROM pm_projects');
    const completedProjects = await get("SELECT COUNT(*) as count FROM pm_projects WHERE fulfillment_status = '履约完成'");
    const avgCompletion = await get('SELECT AVG(completion_pct) as avg FROM pm_projects WHERE completion_pct > 0');

    const byCustomer = await all(`
      SELECT customer, COUNT(*) as count,
        SUM(CASE WHEN fulfillment_status = '履约完成' THEN 1 ELSE 0 END) as completed_count
      FROM pm_projects WHERE customer != '' GROUP BY customer ORDER BY count DESC
    `);

    const byManager = await all(`
      SELECT manager, COUNT(*) as count,
        SUM(CASE WHEN fulfillment_status = '履约完成' THEN 1 ELSE 0 END) as completed_count
      FROM pm_projects WHERE manager != '' GROUP BY manager ORDER BY count DESC
    `);

    const byDelegationType = await all(`
      SELECT delegation_type, COUNT(*) as count
      FROM pm_projects WHERE delegation_type != '' GROUP BY delegation_type ORDER BY count DESC
    `);

    const byProductCategory = await all(`
      SELECT product_category, COUNT(*) as count
      FROM pm_projects WHERE product_category != '' GROUP BY product_category ORDER BY count DESC
    `);

    const upcomingEnd = await all(`
      SELECT id, customer, project_name, end_date, manager, completion_pct
      FROM pm_projects
      WHERE end_date IS NOT NULL AND end_date >= CURRENT_DATE AND end_date <= CURRENT_DATE + INTERVAL '30 days'
        AND fulfillment_status != '履约完成'
      ORDER BY end_date ASC LIMIT 20
    `);

    const workOrderStats = await all(`
      SELECT fulfillment_status, COUNT(*) as count
      FROM pm_work_orders GROUP BY fulfillment_status
    `);

    res.json({
      total_projects: parseInt(totalProjects.count),
      completed_projects: parseInt(completedProjects.count),
      avg_completion: parseFloat(avgCompletion.avg || 0),
      by_customer: byCustomer,
      by_manager: byManager,
      by_delegation_type: byDelegationType,
      by_product_category: byProductCategory,
      upcoming_end: upcomingEnd,
      work_order_stats: workOrderStats
    });
  } catch (err) {
    console.error('Get dashboard error:', err);
    res.status(500).json({ error: 'Failed to get dashboard' });
  }
});

// ============ Filter Options ============

// GET /api/pm/filters - get unique values for filter dropdowns
pmRoutes.get('/filters', async (req, res) => {
  try {
    const customers = await all("SELECT DISTINCT customer FROM pm_projects WHERE customer != '' ORDER BY customer");
    const managers = await all("SELECT DISTINCT manager FROM pm_projects WHERE manager != '' ORDER BY manager");
    const assignees = await all("SELECT DISTINCT assignee FROM pm_projects WHERE assignee != '' ORDER BY assignee");
    const delegationTypes = await all("SELECT DISTINCT delegation_type FROM pm_projects WHERE delegation_type != '' ORDER BY delegation_type");
    const productCategories = await all("SELECT DISTINCT product_category FROM pm_projects WHERE product_category != '' ORDER BY product_category");

    res.json({
      customers: customers.map(r => r.customer),
      managers: managers.map(r => r.manager),
      assignees: assignees.map(r => r.assignee),
      delegation_types: delegationTypes.map(r => r.delegation_type),
      product_categories: productCategories.map(r => r.product_category)
    });
  } catch (err) {
    console.error('Get filters error:', err);
    res.status(500).json({ error: 'Failed to get filters' });
  }
});

// ============ Import ============

// POST /api/pm/import - bulk import projects
pmRoutes.post('/import', async (req, res) => {
  try {
    const { projects, work_orders, po_person_days } = req.body;

    let importedProjects = 0;
    let importedWorkOrders = 0;
    let importedPoDays = 0;

    if (projects && Array.isArray(projects)) {
      for (const p of projects) {
        const id = crypto.randomUUID();
        await query(`
          INSERT INTO pm_projects (id, seq_no, customer, task_no, po_no, work_order, project_name,
            huawei_system, delegation_type, delegation_content, completed_person_days, completion_pct,
            delivery_progress, product_category, manager, assignee, entry_date, start_date, end_date,
            po_issue_date, entry_filing, start_report, start_report_date, progress_report,
            progress_report_last_date, progress_report_last_time, quality_check, qc_report,
            handover_training, completion_report, completion_report_date, customer_satisfaction,
            eisdp_compliance, fulfillment_status, planned_acceptance_month, doc_collection_progress,
            ps_acceptance_progress, report_signer, customer_contact, onsite_acceptance_progress, notes)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41)
        `, [
          id, p.seq_no, p.customer, p.task_no, p.po_no, p.work_order, p.project_name,
          p.huawei_system, p.delegation_type, p.delegation_content, p.completed_person_days, p.completion_pct,
          p.delivery_progress, p.product_category, p.manager, p.assignee, p.entry_date, p.start_date, p.end_date,
          p.po_issue_date, p.entry_filing, p.start_report, p.start_report_date, p.progress_report,
          p.progress_report_last_date, p.progress_report_last_time, p.quality_check, p.qc_report,
          p.handover_training, p.completion_report, p.completion_report_date, p.customer_satisfaction,
          p.eisdp_compliance, p.fulfillment_status || '进行中', p.planned_acceptance_month, p.doc_collection_progress,
          p.ps_acceptance_progress, p.report_signer, p.customer_contact, p.onsite_acceptance_progress, p.notes
        ]);
        importedProjects++;
      }
    }

    if (work_orders && Array.isArray(work_orders)) {
      for (const w of work_orders) {
        const id = crypto.randomUUID();
        await query(`
          INSERT INTO pm_work_orders (id, seq_no, office, customer, work_order_no, order_type, assignee, fulfillment_status, start_date, end_date, notes)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        `, [id, w.seq_no, w.office, w.customer, w.work_order_no, w.order_type, w.assignee, w.fulfillment_status || '进行中', w.start_date, w.end_date, w.notes]);
        importedWorkOrders++;
      }
    }

    if (po_person_days && Array.isArray(po_person_days)) {
      for (const d of po_person_days) {
        const id = crypto.randomUUID();
        await query(`
          INSERT INTO pm_po_person_days (id, po_no, person_days, cutoff_date)
          VALUES ($1,$2,$3,$4)
        `, [id, d.po_no, d.person_days, d.cutoff_date]);
        importedPoDays++;
      }
    }

    res.json({ success: true, imported_projects: importedProjects, imported_work_orders: importedWorkOrders, imported_po_days: importedPoDays });
  } catch (err) {
    console.error('Import error:', err);
    res.status(500).json({ error: 'Failed to import data' });
  }
});

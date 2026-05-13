let tasks = [];
let taskIdCounter = 1;
let vmsList = [];
let networksList = [];
let isCloning = false;
let eventSource = null;
let configs = [];
let createdVMs = [];
let currentTasks = [];
let selectedVMs = new Set();

// Загрузка списков
async function loadVMs() {
    try {
        const response = await fetch('/api/vms');
        const data = await response.json();
        vmsList = data.vms;
    } catch (error) {
        console.error('Error loading VMs:', error);
    }
}

async function loadNetworks() {
    try {
        const response = await fetch('/api/networks');
        const data = await response.json();
        networksList = data.networks;
    } catch (error) {
        console.error('Error loading networks:', error);
    }
}

async function loadConfigs() {
    try {
        const response = await fetch('/api/configs');
        const data = await response.json();
        configs = data.configs || [];
        renderConfigsList();
        refreshCreatedVMs();
    } catch (error) {
        console.error('Error loading configs:', error);
    }
}

async function loadCreatedVMs() {
    if (tasks.length === 0) {
        renderCreatedVMsList([]);
        return;
    }
    
    currentTasks = tasks.map(t => ({
        source_vm_name: t.source_vm_name,
        target_vm_name: t.target_vm_name,
        count: t.count,
        new_folder: t.new_folder,
        network: t.network,
        power_on: t.power_on
    }));
    
    try {
        const response = await fetch('/api/created-vms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tasks: currentTasks })
        });
        
        const data = await response.json();
        createdVMs = data.vms || [];
        selectedVMs.clear();
        renderCreatedVMsList(createdVMs);
    } catch (error) {
        console.error('Ошибка загрузки состояний созданных машин:', error);
        addLog('error', `Ошибка загрузки состояний созданных машин: ${error.message}`);
    }
}

async function refreshCreatedVMs() {
    if (currentTasks.length === 0) {
        return;
    }
    
    addLog('info', 'Обновление состояний созданных машин...');
    
    try {
        const response = await fetch('/api/created-vms/refresh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tasks: currentTasks })
        });
        
        const data = await response.json();
        if (data.vms) {
            data.vms.forEach(updatedVM => {
                const existingVM = createdVMs.find(vm => vm.name === updatedVM.name);
                if (existingVM) {
                    existingVM.power_state = updatedVM.power_state;
                    existingVM.power_state_display = updatedVM.power_state_display;
                }
            });
            renderCreatedVMsList(createdVMs);
            addLog('info', 'Статусы ВМ обновлены');
        }
    } catch (error) {
        console.error('Ошибка обновления статуса созданных машин:', error);
        addLog('error', `Ошибка обновления статуса созданных машин: ${error.message}`);
    }
}

function toggleSelectAll() {
    const selectAllCheckbox = document.getElementById('selectAllCheckbox');
    if (selectAllCheckbox.checked) {
        createdVMs.forEach(vm => selectedVMs.add(vm.name));
    } else {
        selectedVMs.clear();
    }
    renderCreatedVMsList(createdVMs);
    updateSelectedCount();
}

function toggleVMSelect(vmName) {
    if (selectedVMs.has(vmName)) {
        selectedVMs.delete(vmName);
    } else {
        selectedVMs.add(vmName);
    }
    updateSelectedCount();
    
    const selectAllCheckbox = document.getElementById('selectAllCheckbox');
    if (selectAllCheckbox) {
        selectAllCheckbox.checked = selectedVMs.size === createdVMs.length;
        selectAllCheckbox.indeterminate = selectedVMs.size > 0 && selectedVMs.size < createdVMs.length;
    }
}

function updateSelectedCount() {
    const countSpan = document.getElementById('selectedCount');
    if (countSpan) {
        countSpan.textContent = `Selected: ${selectedVMs.size}`;
    }
}

async function batchPowerAction(action) {
    if (selectedVMs.size === 0) {
        addLog('warning', `No VMs selected for ${action}`);
        return;
    }
    
    const actionLabels = {
        'start': 'starting',
        'stop': 'stopping',
        'restart': 'restarting',
        'shutdown': 'shutting down'
    };
    
    addLog('info', `Starting batch ${action} for ${selectedVMs.size} VMs...`);
    
    try {
        const response = await fetch('/api/vms/power/batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ 
                vm_names: Array.from(selectedVMs),
                action: action 
            })
        });
        
        const result = await response.json();
        if (result.status !== 'started') {
            addLog('error', `Ошибка старта выполнения задачи ${action}: ${result.error}`);
        } else {
            addLog('info', result.message);
        }
    } catch (error) {
        console.error('Ошибка управления состоянием ВМ:', error);
        addLog('error', `Ошибка выполнения задачи ${action}: ${error.message}`);
    }
    
    setTimeout(() => refreshCreatedVMs(), 5000);
}

function renderCreatedVMsList(vms) {
    const container = document.getElementById('createdVMsList');
    if (!container) return;
    
    if (vms.length === 0) {
        container.innerHTML = '<div class="empty-created-vms">Нет найденных машин. Загрузите конфиг и обновите.</div>';
        return;
    }
    
    container.innerHTML = `
        <div class="select-all-container">
            <input type="checkbox" id="selectAllCheckbox" class="select-all-checkbox" onchange="toggleSelectAll()">
            <label for="selectAllCheckbox" class="select-all-label">Выбрать все</label>
            <span id="selectedCount" class="selected-count">Выбраны: 0</span>
        </div>
        <div class="batch-actions">
            <span class="batch-actions-title">Действия:</span>
            <div class="batch-actions-buttons">
                <button class="batch-action-btn batch-action-start" onclick="batchPowerAction('start')">▶ Запустить выделенные</button>
                <button class="batch-action-btn batch-action-stop" onclick="batchPowerAction('stop')">⏹ Остановить выделенные</button>
                <button class="batch-action-btn batch-action-restart" onclick="batchPowerAction('restart')">⟳ Перезапустить выделенные</button>
                <button class="batch-action-btn batch-action-shutdown" onclick="batchPowerAction('shutdown')">Выключить выделенные</button>
            </div>
        </div>
        ${vms.map(vm => `
            <div class="created-vm-item">
                <input type="checkbox" class="vm-checkbox" data-vm-name="${escapeHtml(vm.name)}" 
                       ${selectedVMs.has(vm.name) ? 'checked' : ''}
                       onchange="toggleVMSelect('${escapeHtml(vm.name)}')">
                <div class="created-vm-content">
                    <div class="created-vm-header">
                        <span class="created-vm-name">${escapeHtml(vm.name)}</span>
                        <span class="created-vm-index">#${vm.index}</span>
                    </div>
                    <div class="created-vm-source">Родительская: ${escapeHtml(vm.source)}</div>
                    ${vm.folder ? `<div class="created-vm-folder">Папка: ${escapeHtml(vm.folder)}</div>` : ''}
                    <div class="created-vm-power-state">${vm.power_state_display}</div>
                    <div class="created-vm-actions">
                        <button class="vm-action-btn vm-action-start" onclick="powerCreatedVM('${escapeHtml(vm.name)}', 'start')">▶ Запустить</button>
                        <button class="vm-action-btn vm-action-stop" onclick="powerCreatedVM('${escapeHtml(vm.name)}', 'stop')">⏹ Остановить</button>
                        <button class="vm-action-btn vm-action-restart" onclick="powerCreatedVM('${escapeHtml(vm.name)}', 'restart')">⟳ Перезапустить</button>
                        <button class="vm-action-btn vm-action-shutdown" onclick="powerCreatedVM('${escapeHtml(vm.name)}', 'shutdown')">Выключить</button>
                    </div>
                </div>
            </div>
        `).join('')}
    `;
    
    updateSelectedCount();
}

async function powerCreatedVM(vmName, action) {
    const actionLabels = {
        'start': 'starting',
        'stop': 'stopping',
        'restart': 'restarting',
        'shutdown': 'shutting down'
    };
    
    addLog('info', `${actionLabels[action]} ${vmName}...`);
    
    try {
        const response = await fetch('/api/vm/power', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ vm_name: vmName, action: action })
        });
        
        const result = await response.json();
        if (result.status !== 'started') {
            addLog('error', `Ошибка ${action} ${vmName}: ${result.error}`);
        }
    } catch (error) {
        console.error('Ошибка изменения статуса:', error);
        addLog('error', `Ошибка ${action} ${vmName}: ${error.message}`);
    }
    
    setTimeout(() => refreshCreatedVMs(), 3000);
}

function renderConfigsList() {
    const container = document.getElementById('configsList');
    if (!container) return;
    
    if (configs.length === 0) {
        container.innerHTML = '<div class="empty-state">No saved configs</div>';
        return;
    }
    
    container.innerHTML = configs.map(config => `
        <div class="config-item" data-config-name="${escapeHtml(config.name)}">
            <div class="config-name">${escapeHtml(config.template_name)}</div>
            <div class="config-meta">
                <span>${config.clone_tasks_count} задач (ВМ)</span>
            </div>
            <div class="config-actions">
                <button class="btn-outline" onclick="loadConfig('${config.name}')">Загрузить</button>
                <button class="btn-danger" onclick="deleteConfig('${config.name}')">Удалить</button>
            </div>
        </div>
    `).join('');
}

async function loadConfig(configName) {
    try {
        const response = await fetch(`/api/configs/${configName}`);
        const data = await response.json();
        
        if (data.clone_tasks) {
            tasks = data.clone_tasks.map((task, idx) => ({
                id: taskIdCounter++,
                source_vm_name: task.source_vm_name || '',
                target_vm_name: task.target_vm_name || '',
                count: task.count || 1,
                start_index: task.start_index || 1, 
                power_on: task.power_on || false,
                new_folder: task.new_folder || '',
                network: task.network || [{ start: 0, step: 1 }]
            }));
            
            renderTasks();
            addLog('info', `Загружен конфиг: ${data.template_name}`);
            
            await loadCreatedVMs();
            
            document.querySelectorAll('.config-item').forEach(el => {
                el.classList.remove('active');
                if (el.dataset.configName === configName) {
                    el.classList.add('active');
                }
            });
        }
    } catch (error) {
        console.error('Ошибка загрузки конфига:', error);
        addLog('error', `Ошибка загрузки конфига: ${error.message}`);
    }
}

async function saveCurrentConfig() {
    const configName = document.getElementById('configName').value.trim();
    const templateName = document.getElementById('templateName').value.trim() || configName;
    
    if (!configName) {
        alert('Please enter a config name');
        return;
    }
    
    if (tasks.length === 0) {
        alert('No tasks to save');
        return;
    }
    
    const configData = {
        name: configName,
        template_name: templateName,
        clone_tasks: tasks.map(task => ({
            source_vm_name: task.source_vm_name,
            target_vm_name: task.target_vm_name,
            new_folder: task.new_folder,
            power_on: task.power_on,
            network: task.network,
            count: task.count,
            start_index: task.start_index || 1
        }))
    };
    
    try {
        const response = await fetch('/api/configs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(configData)
        });
        
        const result = await response.json();
        if (result.status === 'success') {
            addLog('info', `Конфиг сохранён как ${result.config_name}`);
            closeSaveModal();
            await loadConfigs();
        } else {
            addLog('error', `Ошибка сохранения конфига: ${result.error}`);
        }
    } catch (error) {
        console.error('Ошибка сохранения конфига:', error);
        addLog('error', `Ошибка сохранения конфига: ${error.message}`);
    }
}


async function deleteConfig(configName) {
    if (!confirm(`Delete config "${configName}"?`)) return;
    
    try {
        const response = await fetch(`/api/configs/${configName}`, {
            method: 'DELETE'
        });
        
        const result = await response.json();
        if (result.status === 'success') {
            addLog('info', `Конфиг удалён: ${configName}`);
            await loadConfigs();
        } else {
            addLog('error', `Ошибка удаления конфига: ${result.error}`);
        }
    } catch (error) {
        console.error('Ошибка удаления конфига:', error);
        addLog('error', `Ошибка удаления конфига: ${error.message}`);
    }
}

function showSaveModal() {
    document.getElementById('saveModal').style.display = 'block';
    document.getElementById('configName').value = '';
    document.getElementById('templateName').value = '';
}

function closeSaveModal() {
    document.getElementById('saveModal').style.display = 'none';
}

function clearLogs() {
    const logsContainer = document.getElementById('logsContainer');
    logsContainer.innerHTML = '';
    addLog('info', 'Логи очищены');
}

function addLog(type, message, vmName = null, progress = null) {
    const logsContainer = document.getElementById('logsContainer');
    const logDiv = document.createElement('div');
    logDiv.className = 'log-entry';
    
    const colors = {
        'start_clone': '#3b82f6',
        'complete': '#10b981',
        'error': '#ef4444',
        'skip': '#f59e0b',
        'progress': '#06b6d4',
        'info': '#6b7280',
        'start': '#8b5cf6',
        'power_action': '#f59e0b',
        'batch_power_action': '#8b5cf6'
    };
    
    logDiv.style.borderLeftColor = colors[type] || '#6b7280';
    
    const time = new Date().toLocaleTimeString();
    
    let html = `<span class="log-time">${time}</span>`;
    if (vmName) {
        html += `<span class="log-vm">[${vmName}]</span>`;
    }
    html += `<span class="log-message">${escapeHtml(message)}</span>`;
    if (progress && progress > 0) {
        html += `<span class="log-progress">${progress}%</span>`;
    }
    
    logDiv.innerHTML = html;
    logsContainer.appendChild(logDiv);
    logsContainer.scrollTop = logsContainer.scrollHeight;
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function updateProgressBar(percent) {
    const progressBar = document.getElementById('progressBar');
    const progressFill = document.getElementById('progressFill');
    
    if (progressBar && progressFill) {
        progressBar.style.display = 'block';
        const roundedPercent = Math.round(percent);
        progressFill.style.width = `${roundedPercent}%`;
        progressFill.textContent = `${roundedPercent}%`;
        
        if (roundedPercent === 100) {
            progressFill.style.background = '#10b981';
        } else {
            progressFill.style.background = '#3b82f6';
        }
    }
}

function resetUI() {
    isCloning = false;
    const startBtn = document.getElementById('startBtn');
    if (startBtn) {
        startBtn.disabled = false;
        startBtn.textContent = 'Start Cloning';
    }
    
    setTimeout(() => {
        const progressBar = document.getElementById('progressBar');
        const progressFill = document.getElementById('progressFill');
        if (progressBar && progressFill && progressFill.style.width !== '0%') {
            progressFill.style.width = '0%';
            progressFill.textContent = '0%';
            progressFill.style.background = '#3b82f6';
            
            setTimeout(() => {
                if (!isCloning) {
                    progressBar.style.display = 'none';
                }
            }, 3000);
        }
    }, 1000);
}

function renderVMSelect(taskId, currentValue) {
    const filteredVMs = currentValue 
        ? vmsList.filter(vm => vm.name.toLowerCase().includes(currentValue.toLowerCase()))
        : vmsList;
    
    return `
        <div class="vm-select-container" data-task-id="${taskId}">
            <input type="text" 
                   class="vm-search-input" 
                   placeholder="" 
                   value="${escapeHtml(currentValue)}"
                   autocomplete="off"
                   oninput="filterVMs(${taskId}, this.value)">
            <div class="vm-dropdown" id="vm-dropdown-${taskId}">
                ${filteredVMs.map(vm => `
                    <div class="vm-option" onclick="selectVM(${taskId}, '${escapeHtml(vm.name)}')">
                        ${escapeHtml(vm.name)}
                    </div>
                `).join('')}
                ${filteredVMs.length === 0 ? '<div class="vm-option" style="color: #9ca3af;">ВМ не найдены</div>' : ''}
            </div>
        </div>
    `;
}

// Глобальная функция для фильтрации VM
window.filterVMs = function(taskId, searchText) {
    const filteredVMs = vmsList.filter(vm => 
        vm.name.toLowerCase().includes(searchText.toLowerCase())
    );
    
    const dropdown = document.getElementById(`vm-dropdown-${taskId}`);
    if (dropdown) {
        dropdown.innerHTML = filteredVMs.map(vm => `
            <div class="vm-option" onclick="selectVM(${taskId}, '${escapeHtml(vm.name)}')">
                ${escapeHtml(vm.name)}
            </div>
        `).join('');
        
        if (filteredVMs.length === 0) {
            dropdown.innerHTML = '<div class="vm-option" style="color: #9ca3af;">ВМ не найдены</div>';
        }
        
        dropdown.classList.add('active');
    }
    
    const task = tasks.find(t => t.id === taskId);
    if (task) {
        task.source_vm_name = searchText;
    }
};

window.selectVM = function(taskId, vmName) {
    const task = tasks.find(t => t.id === taskId);
    if (task) {
        task.source_vm_name = vmName;
    }
    
    const container = document.querySelector(`.vm-select-container[data-task-id="${taskId}"]`);
    if (container) {
        const input = container.querySelector('.vm-search-input');
        if (input) {
            input.value = vmName;
        }
        
        const existingInfo = container.querySelector('.selected-vm-info');
        if (existingInfo) {
            existingInfo.remove();
        }
    }
    
    const dropdown = document.getElementById(`vm-dropdown-${taskId}`);
    if (dropdown) {
        dropdown.classList.remove('active');
    }
};

function updateNetworkMac(taskId, index, keepOriginalMac) {
    const task = tasks.find(t => t.id === taskId);
    if (task && task.network[index]) {
        task.network[index].keep_original_mac = keepOriginalMac;
        renderTasks();
    }
}

document.addEventListener('click', function(event) {
    if (!event.target.closest('.vm-select-container')) {
        document.querySelectorAll('.vm-dropdown').forEach(dropdown => {
            dropdown.classList.remove('active');
        });
    }
});

function renderTasks() {
    const container = document.getElementById('tasksContainer');
    if (!container) return;
    
    container.innerHTML = '';
    
    tasks.forEach(task => {
        const taskDiv = document.createElement('div');
        taskDiv.className = 'task-card';
        taskDiv.innerHTML = `
            <button class="remove-task" onclick="removeTask(${task.id})">✖</button>
            
            <div class="form-group">
                <small style="color: #6b7280; font-size: 14px;">Исходная ВМ (Gold)</small>
                ${renderVMSelect(task.id, task.source_vm_name)}
            </div>
            
            <div class="form-group">
                <small style="color: #6b7280; font-size: 14px;">Целевое имя клона</small>
                <input type="text" placeholder="Вид после создания: VM_NAME-i. Оставить пустым для использования имени GOLD ВМ" 
                       value="${escapeHtml(task.target_vm_name || '')}" 
                       onchange="updateTask(${task.id}, 'target_vm_name', this.value)">
            </div>
            
            <div class="form-group">
                <small style="color: #6b7280; font-size: 14px;">Количество</small>
                <input type="number" min="1" max="50" value="${task.count}" 
                       onchange="updateTask(${task.id}, 'count', parseInt(this.value))">
            </div>
            
            <div class="form-group">
                <small style="color: #6b7280; font-size: 14px;">Начальный номер</small>
                <input type="number" min="1" max="999" value="${task.start_index || 1}" 
                       onchange="updateTask(${task.id}, 'start_index', parseInt(this.value))">
            </div>
            
            <div class="form-group">
                <small style="color: #6b7280; font-size: 14px;">Название папки</small>
                <input type="text" placeholder="Вид после создания: FOLDER-i" value="${escapeHtml(task.new_folder || '')}" 
                       onchange="updateTask(${task.id}, 'new_folder', this.value)">
            </div>
            
            <div class="form-group checkbox">
                <label>
                    <input type="checkbox" ${task.power_on ? 'checked' : ''} 
                           onchange="updateTask(${task.id}, 'power_on', this.checked)">
                    Включить после клонирования
                </label>
            </div>
            
            <div class="networks-section form-group">
                <small style="color: #6b7280; font-size: 14px;">Настройка интерфейсов</small>
                <div id="networks-${task.id}">
                    ${task.network.map((net, idx) => `
                        <div class="network-item">
                            <input type="number" placeholder="Начальная сеть" value="${net.start}" 
                                   onchange="updateNetwork(${task.id}, ${idx}, 'start', parseInt(this.value))">
                            <input type="number" placeholder="Шаг" value="${net.step}" 
                                   onchange="updateNetwork(${task.id}, ${idx}, 'step', parseInt(this.value))">
                            <label style="display: flex; align-items: center; gap: 4px; font-size: 12px; white-space: nowrap;">
                                <input type="checkbox" ${net.keep_original_mac ? 'checked' : ''} 
                                       onchange="updateNetworkMac(${task.id}, ${idx}, this.checked)">
                                Оставить оригинальный MAC
                            </label>
                            ${idx > 0 ? `<button onclick="removeNetwork(${task.id}, ${idx})" style="background: #ef4444; color: white; border: none; padding: 4px 12px; border-radius: 4px; cursor: pointer;">Удалить</button>` : ''}
                        </div>
                    `).join('')}
                </div>
                <button class="add-network-btn" onclick="addNetwork(${task.id})">+ Добавить интерфейс</button>
            </div>
        `;
        container.appendChild(taskDiv);
    });
}

function addTask() {
    tasks.push({
        id: taskIdCounter++,
        source_vm_name: '',
        target_vm_name: '',
        count: 1,
        start_index: 1,
        power_on: false,
        new_folder: '',
        network: [{ start: 0, step: 1, keep_original_mac: false }]
    });
    renderTasks();
}

function removeTask(id) {
    tasks = tasks.filter(t => t.id !== id);
    renderTasks();
    loadCreatedVMs();
}

function updateTask(id, field, value) {
    const task = tasks.find(t => t.id === id);
    if (task) {
        task[field] = value;
        if (field !== 'source_vm_name') {
            renderTasks();
        }
        loadCreatedVMs();
    }
}

function updateNetwork(taskId, index, field, value) {
    const task = tasks.find(t => t.id === taskId);
    if (task && task.network[index]) {
        task.network[index][field] = value;
        renderTasks();
    }
}

function addNetwork(taskId) {
    const task = tasks.find(t => t.id === taskId);
    if (task) {
        task.network.push({ start: 0, step: 1, keep_original_mac: false });
        renderTasks();
    }
}

function removeNetwork(taskId, index) {
    const task = tasks.find(t => t.id === taskId);
    if (task) {
        task.network.splice(index, 1);
        renderTasks();
    }
}

async function startCloning() {
    if (tasks.length === 0) {
        addLog('error', 'Нет задач для клонирования');
        return;
    }
    
    const invalidTasks = tasks.filter(t => !t.source_vm_name);
    if (invalidTasks.length > 0) {
        addLog('error', `Выберите ВМ для всех задач (${invalidTasks.length} задач пропущено)`);
        return;
    }
    
    if (isCloning) {
        addLog('warning', 'Клонирование уже идёт');
        return;
    }
    
    isCloning = true;
    const startBtn = document.getElementById('startBtn');
    startBtn.disabled = true;
    startBtn.textContent = 'Клонирование в процессе...';
    
    const logsContainer = document.getElementById('logsContainer');
    logsContainer.innerHTML = '';
    
    const progressBar = document.getElementById('progressBar');
    const progressFill = document.getElementById('progressFill');
    progressBar.style.display = 'block';
    progressFill.style.width = '0%';
    progressFill.textContent = '0%';
    progressFill.style.background = '#3b82f6';
    
    addLog('start', `Начало клонирования ${tasks.length} ВМ...`);
    
    if (eventSource) {
        eventSource.close();
    }
    
    eventSource = new EventSource('/api/stream');
    
    eventSource.onmessage = function(event) {
        try {
            const data = JSON.parse(event.data);
            
            switch(data.type) {
                case 'progress':
                    if (data.data && data.data.percent !== undefined) {
                        updateProgressBar(data.data.percent);
                    }
                    if (data.data && data.data.message) {
                        addLog('progress', data.data.message, data.data.vm_name, data.data.percent);
                    }
                    break;
                    
                case 'batch_progress':
                    if (data.data && data.data.percent !== undefined) {
                        updateProgressBar(data.data.percent);
                    }
                    break;
                    
                case 'complete':
                    addLog('complete', data.data.message || data.data, data.data.vm_name);
                    break;
                    
                case 'error':
                    addLog('error', data.data.message || data.data, data.data.vm_name);
                    break;
                    
                case 'skip':
                    addLog('skip', data.data.message || data.data, data.data.vm_name);
                    break;
                    
                case 'start_clone':
                    addLog('start_clone', data.data.message || `Начало ${data.data.vm_name}`, data.data.vm_name);
                    break;
                    
                case 'power_action':
                    addLog('power_action', data.data.message, data.data.vm_name);
                    if (data.data.status === 'completed') {
                        setTimeout(() => refreshCreatedVMs(), 2000);
                    }
                    break;
                    
                case 'batch_power_action':
                    addLog('batch_power_action', data.data.message);
                    if (data.data.status === 'completed') {
                        setTimeout(() => refreshCreatedVMs(), 3000);
                    }
                    break;
                    
                case 'reset':
                    resetUI();
                    if (eventSource) {
                        eventSource.close();
                        eventSource = null;
                    }
                    setTimeout(() => loadCreatedVMs(), 2000);
                    break;
                    
                default:
                    if (data.data && data.data.message) {
                        addLog(data.type, data.data.message, data.data.vm_name);
                    } else if (typeof data.data === 'string') {
                        addLog(data.type, data.data);
                    }
            }
        } catch (error) {
            console.error('Error processing SSE message:', error);
        }
    };
    
    eventSource.onerror = function(error) {
        console.error('Ошибка SSE:', error);
        addLog('error', 'Ошибка SSE, но клонирование может продолжаться');
    };
    
    try {
        const response = await fetch('/api/clone/batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tasks: tasks.map(t => ({
                source_vm_name: t.source_vm_name,
                target_vm_name: t.target_vm_name,
                count: t.count,
                start_index: t.start_index || 1,
                power_on: t.power_on,
                new_folder: t.new_folder,
                network: t.network
            })) })
        });
        
        const result = await response.json();
        if (result.status !== 'started') {
            addLog('error', 'Ошибка начала клонирования');
            resetUI();
        }
    } catch (error) {
        addLog('error', `Ошибка: ${error.message}`);
        resetUI();
    }
}

function stopCloning() {
    if (eventSource) {
        eventSource.close();
        eventSource = null;
    }
    resetUI();
    addLog('info', 'Операция клонирования остановлена пользователем');
}

function switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.remove('active');
    });
    document.querySelectorAll('.tab-content').forEach(content => {
        content.classList.remove('active');
    });
    
    document.querySelector(`.tab-btn[data-tab="${tabName}"]`).classList.add('active');
    document.getElementById(`${tabName}-tab`).classList.add('active');
}

async function init() {
    await loadVMs();
    await loadNetworks();
    await loadConfigs();
    addTask();
    
    document.getElementById('startBtn').addEventListener('click', startCloning);
    document.getElementById('addTaskBtn').addEventListener('click', addTask);
    document.getElementById('saveConfigBtn').addEventListener('click', showSaveModal);
    document.getElementById('stopBtn').addEventListener('click', stopCloning);
    document.getElementById('clearLogsBtn').addEventListener('click', clearLogs);
    document.getElementById('refreshVMsBtn').addEventListener('click', refreshCreatedVMs);
    
    window.onclick = function(event) {
        const modal = document.getElementById('saveModal');
        if (event.target === modal) {
            closeSaveModal();
        }
    };
}

document.addEventListener('DOMContentLoaded', init);